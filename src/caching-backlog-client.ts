import type { Backlog } from "backlog-js";
import { type EntityCache, documentKey, issueKey, projectUsersKey, usersKey } from "./entity-cache.js";

// Ties each cache-aware case's parameter/return types directly to the real
// `Backlog` method signatures, so a `backlog-js` upgrade that renames or
// reshapes a cached method's parameters or entity shape is caught by
// typecheck here, instead of silently compiling against `any` and failing
// only at runtime.
type MethodParams<M extends keyof Backlog> = Backlog[M] extends (...args: infer A) => unknown ? A : never;
type MethodResult<M extends keyof Backlog> = Backlog[M] extends (...args: never[]) => Promise<infer R> ? R : never;

/**
 * Runs `op`, swallowing (and logging) any error instead of letting it
 * propagate. Cache reads/writes are a performance optimisation layered on
 * top of an already-successful (or already-failed, and already-handled)
 * Backlog API call — a transient Durable Object storage error must never
 * turn a successful Backlog mutation into a reported tool failure (which
 * would otherwise risk the calling agent retrying and creating a duplicate
 * issue/document), and must never turn a live-fetch-would-have-succeeded
 * read into a hard error either.
 */
async function safely(op: () => Promise<unknown>): Promise<void> {
	try {
		await op();
	} catch (error) {
		console.error("entity cache operation failed (ignored, falling through to live data):", error);
	}
}

/** Like `cache.get`, but treats a cache error as a miss instead of throwing. */
async function safeGet<T>(cache: EntityCache, key: string): Promise<T | undefined> {
	try {
		return await cache.get<T>(key);
	} catch (error) {
		console.error("entity cache read failed (treating as a miss):", error);
		return undefined;
	}
}

/**
 * Wraps a real `Backlog` client so that a handful of frequently re-fetched
 * entities (issues, documents, users, project users) are served from the
 * session-scoped {@link EntityCache} instead of re-hitting the Backlog API.
 *
 * The cache always holds the FULL entity — field projection (see
 * `shapeResult` in tools.ts) happens after the read, so a tool call that asks
 * for a different/larger field set than a previous call still resolves from
 * cache with zero extra Backlog API round-trips.
 *
 * Every other method (getMyself, getProjects, getIssues, getIssueComments,
 * getNotifications, getUserActivities, getProject, getDocumentTree, ...) is
 * passed through unchanged via the Proxy's default branch.
 */
export function wrapBacklogWithCache(backlog: Backlog, cache: EntityCache): Backlog {
	// Fetches `key` from cache; on a miss, calls `fetch()`, caches the result
	// (passing `fetchedAt` so a concurrent invalidation can't be resurrected —
	// see `EntityCache.set`), and returns it. Shared by the three single-key
	// read cases below — getIssue needs its own bespoke version since it
	// caches the result under two keys (see the id/issueKey aliasing note on
	// that case).
	const cachedRead = <T>(key: string, fetch: () => Promise<T>) => async (): Promise<T> => {
		const hit = await safeGet<T>(cache, key);
		if (hit) return hit;
		const fetchedAt = Date.now();
		const value = await fetch();
		await safely(() => cache.set(key, value, fetchedAt));
		return value;
	};

	// Caches an issue-shaped entity under both its numeric-id and issueKey
	// aliases, skipping either alias that's missing/falsy (defends against a
	// malformed or future-reshaped Backlog response producing the collision
	// key "issue:undefined", which would be shared across any issue hitting
	// the same degenerate case in this session).
	const cacheIssueAliases = (issue: { id?: number; issueKey?: string }, fetchedAt?: number) =>
		safely(() =>
			Promise.all([
				issue.id != null ? cache.set(issueKey(issue.id), issue, fetchedAt) : undefined,
				issue.issueKey ? cache.set(issueKey(issue.issueKey), issue, fetchedAt) : undefined,
			]),
		);

	return new Proxy(backlog, {
		get(target, prop, receiver) {
			switch (prop) {
				case "getIssue":
					return async (idOrKey: MethodParams<"getIssue">[0]): Promise<MethodResult<"getIssue">> => {
						const hit = await safeGet<MethodResult<"getIssue">>(cache, issueKey(idOrKey));
						if (hit) return hit;
						const fetchedAt = Date.now();
						const issue = await target.getIssue(idOrKey);
						// Issues are addressable by numeric id or by issueKey, so index
						// under both aliases now to make a later lookup by either form
						// a cache hit.
						await cacheIssueAliases(issue, fetchedAt);
						return issue;
					};

				case "getDocument":
					return (documentId: MethodParams<"getDocument">[0]) =>
						cachedRead(documentKey(documentId), () => target.getDocument(documentId))();

				case "getUsers":
					return cachedRead(usersKey(), () => target.getUsers());

				case "getProjectUsers":
					return (projectIdOrKey: MethodParams<"getProjectUsers">[0]) =>
						cachedRead(projectUsersKey(projectIdOrKey), () => target.getProjectUsers(projectIdOrKey))();

				// ── Writes: write-through (store the returned entity) plus
				// invalidation of any stale alias key. Cache housekeeping here is
				// always best-effort (see `safely`): the Backlog mutation has
				// already succeeded by the time we touch the cache, so a cache
				// error must never be reported back as a tool failure. ──────────
				case "postIssue":
					return async (params: MethodParams<"postIssue">[0]): Promise<MethodResult<"postIssue">> => {
						const created = await target.postIssue(params);
						await cacheIssueAliases(created);
						return created;
					};

				case "patchIssue":
					return async (
						idOrKey: MethodParams<"patchIssue">[0],
						params: MethodParams<"patchIssue">[1],
					): Promise<MethodResult<"patchIssue">> => {
						const updated = await target.patchIssue(idOrKey, params);
						// The caller's idOrKey necessarily identifies the same issue as
						// `updated`, so it's always one of these two canonical keys —
						// nothing else needs invalidating.
						await cacheIssueAliases(updated);
						return updated;
					};

				case "postIssueComments":
					return async (
						idOrKey: MethodParams<"postIssueComments">[0],
						params: MethodParams<"postIssueComments">[1],
					): Promise<MethodResult<"postIssueComments">> => {
						const result = await target.postIssueComments(idOrKey, params);
						// A new comment changes the issue's `updated` timestamp; the
						// cached issue is now stale. Look up the cached entry (if any)
						// to discover both of its aliases, and invalidate both, since
						// the caller's idOrKey form might differ from either.
						await safely(async () => {
							const cached = await cache.get<{ id: number; issueKey: string }>(issueKey(idOrKey));
							if (cached) {
								await Promise.all([cache.delete(issueKey(cached.id)), cache.delete(issueKey(cached.issueKey))]);
							} else {
								await cache.delete(issueKey(idOrKey));
							}
						});
						return result;
					};

				case "addDocument":
					return async (params: MethodParams<"addDocument">[0]): Promise<MethodResult<"addDocument">> => {
						const created = await target.addDocument(params);
						await safely(() => cache.set(documentKey(created.id), created));
						return created;
					};

				case "deleteDocument":
					return async (documentId: MethodParams<"deleteDocument">[0]): Promise<MethodResult<"deleteDocument">> => {
						const result = await target.deleteDocument(documentId);
						await safely(() => cache.delete(documentKey(documentId)));
						return result;
					};

				default: {
					const value = Reflect.get(target, prop, receiver);
					return typeof value === "function" ? value.bind(target) : value;
				}
			}
		},
	}) as unknown as Backlog;
}
