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
	return new Proxy(backlog, {
		get(target: any, prop, receiver) {
			switch (prop) {
				case "getIssue":
					return async (idOrKey: string | number) => {
						const hit = await cache.get<any>(issueKey(idOrKey));
						if (hit) return hit;
						const issue = await target.getIssue(idOrKey);
						await Promise.all([cache.set(issueKey(issue.id), issue), cache.set(issueKey(issue.issueKey), issue)]);
						return issue;
					};

				case "getDocument":
					return async (documentId: string) => {
						const hit = await cache.get<any>(documentKey(documentId));
						if (hit) return hit;
						const document = await target.getDocument(documentId);
						await cache.set(documentKey(document.id), document);
						return document;
					};

				case "getUsers":
					return async () => {
						const hit = await cache.get<any>(usersKey());
						if (hit) return hit;
						const users = await target.getUsers();
						await cache.set(usersKey(), users);
						return users;
					};

				case "getProjectUsers":
					return async (projectIdOrKey: string | number) => {
						const key = projectUsersKey(projectIdOrKey);
						const hit = await cache.get<any>(key);
						if (hit) return hit;
						const users = await target.getProjectUsers(projectIdOrKey);
						await cache.set(key, users);
						return users;
					};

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
						const keyById = issueKey(updated.id);
						const keyByKey = issueKey(updated.issueKey);
						const keyByArg = issueKey(idOrKey);
						await Promise.all([
							cache.set(keyById, updated),
							cache.set(keyByKey, updated),
							// Only delete the caller's key if it isn't one we just wrote,
							// to avoid a set/delete race on the same cache entry.
							...(keyByArg !== keyById && keyByArg !== keyByKey ? [cache.delete(keyByArg)] : []),
						]);
						return updated;
					};

				case "postIssueComments":
					return async (idOrKey: string | number, params: any) => {
						const result = await target.postIssueComments(idOrKey, params);
						// A new comment changes the issue's `updated` timestamp; the cached
						// issue is now stale. Invalidate it under the caller's key, and
						// under both id/issueKey aliases if we have them cached.
						const keyByArg = issueKey(idOrKey);
						const cached = await cache.get<{ id: number; issueKey: string }>(keyByArg);
						const deletions = [cache.delete(keyByArg)];
						if (cached) {
							deletions.push(cache.delete(issueKey(cached.id)), cache.delete(issueKey(cached.issueKey)));
						}
						await Promise.all(deletions);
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
