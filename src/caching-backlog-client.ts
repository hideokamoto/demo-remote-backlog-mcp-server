import type { Backlog } from "backlog-js";
import { type EntityCache, documentKey, issueKey, projectUsersKey, usersKey } from "./entity-cache.js";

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
	// Fetches `key` from cache; on a miss, calls `fetch()`, caches the result,
	// and returns it. Shared by the three single-key read cases below — getIssue
	// needs its own bespoke version since it caches the result under two keys
	// (see the id/issueKey aliasing note on that case).
	const cachedRead = <T>(key: string, fetch: () => Promise<T>) => async (): Promise<T> => {
		const hit = await cache.get<T>(key);
		if (hit) return hit;
		const value = await fetch();
		await cache.set(key, value);
		return value;
	};

	return new Proxy(backlog, {
		get(target: any, prop, receiver) {
			switch (prop) {
				case "getIssue":
					return async (idOrKey: string | number) => {
						const hit = await cache.get<any>(issueKey(idOrKey));
						if (hit) return hit;
						const issue = await target.getIssue(idOrKey);
						// Issues are addressable by numeric id or by issueKey, so index
						// under both aliases now to make a later lookup by either form
						// a cache hit.
						await Promise.all([cache.set(issueKey(issue.id), issue), cache.set(issueKey(issue.issueKey), issue)]);
						return issue;
					};

				case "getDocument":
					return (documentId: string) =>
						cachedRead(documentKey(documentId), () => target.getDocument(documentId))();

				case "getUsers":
					return cachedRead(usersKey(), () => target.getUsers());

				case "getProjectUsers":
					return (projectIdOrKey: string | number) =>
						cachedRead(projectUsersKey(projectIdOrKey), () => target.getProjectUsers(projectIdOrKey))();

				// ── Writes: write-through (store the returned entity) plus
				// invalidation of any stale alias key. ─────────────────────────
				case "postIssue":
					return async (params: any) => {
						const created = await target.postIssue(params);
						await Promise.all([
							cache.set(issueKey(created.id), created),
							cache.set(issueKey(created.issueKey), created),
						]);
						return created;
					};

				case "patchIssue":
					return async (idOrKey: string | number, params: any) => {
						const updated = await target.patchIssue(idOrKey, params);
						// The caller's idOrKey necessarily identifies the same issue as
						// `updated`, so it's always one of these two canonical keys —
						// nothing else needs invalidating.
						await Promise.all([
							cache.set(issueKey(updated.id), updated),
							cache.set(issueKey(updated.issueKey), updated),
						]);
						return updated;
					};

				case "postIssueComments":
					return async (idOrKey: string | number, params: any) => {
						const result = await target.postIssueComments(idOrKey, params);
						// A new comment changes the issue's `updated` timestamp; the
						// cached issue is now stale. Look up the cached entry (if any)
						// to discover both of its aliases, and invalidate both, since
						// the caller's idOrKey form might differ from either.
						const cached = await cache.get<{ id: number; issueKey: string }>(issueKey(idOrKey));
						if (cached) {
							await Promise.all([cache.delete(issueKey(cached.id)), cache.delete(issueKey(cached.issueKey))]);
						} else {
							await cache.delete(issueKey(idOrKey));
						}
						return result;
					};

				case "addDocument":
					return async (params: any) => {
						const created = await target.addDocument(params);
						await cache.set(documentKey(created.id), created);
						return created;
					};

				case "deleteDocument":
					return async (documentId: string) => {
						const result = await target.deleteDocument(documentId);
						await cache.delete(documentKey(documentId));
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
