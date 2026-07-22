import type { Backlog } from "backlog-js";
import { describe, expect, it, vi } from "vitest";
import { wrapBacklogWithCache } from "./caching-backlog-client.js";
import type { EntityCache } from "./entity-cache.js";

/** Simple in-memory EntityCache, independent of the Durable Object implementation. */
function memoryCache(): EntityCache {
	const store = new Map<string, unknown>();
	return {
		get: vi.fn(async (key: string) => store.get(key)),
		set: vi.fn(async (key: string, data: unknown) => {
			store.set(key, data);
		}),
		delete: vi.fn(async (key: string) => {
			store.delete(key);
		}),
	} as unknown as EntityCache;
}

/** A bare fake Backlog target: every method is a vi.fn() returning the given value. */
function fakeTarget(overrides: Record<string, unknown> = {}) {
	return new Proxy({ ...overrides } as Record<string | symbol, unknown>, {
		get: (target, prop) => {
			if (!(prop in target)) target[prop] = vi.fn();
			return target[prop];
		},
	});
}

describe("wrapBacklogWithCache", () => {
	describe("getIssue", () => {
		it("fetches from Backlog on a miss and caches under both id and issueKey", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			const target = fakeTarget({ getIssue });
			const cache = memoryCache();
			const backlog = wrapBacklogWithCache(target as unknown as Backlog, cache);

			const result = await backlog.getIssue("DEMO-1");

			expect(result).toEqual({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			expect(getIssue).toHaveBeenCalledTimes(1);
		});

		it("serves a second call for the same key from cache without hitting Backlog again", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, memoryCache());

			await backlog.getIssue("DEMO-1");
			await backlog.getIssue("DEMO-1");

			expect(getIssue).toHaveBeenCalledTimes(1);
		});

		it("serves a lookup by numeric id from cache after the first fetch was by issueKey (aliasing)", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, memoryCache());

			await backlog.getIssue("DEMO-1");
			const result = await backlog.getIssue(101);

			expect(getIssue).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
		});
	});

	describe("getDocument", () => {
		it("caches by document id", async () => {
			const getDocument = vi.fn().mockResolvedValue({ id: "doc-1", title: "Notes" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getDocument }) as unknown as Backlog, memoryCache());

			await backlog.getDocument("doc-1");
			await backlog.getDocument("doc-1");

			expect(getDocument).toHaveBeenCalledTimes(1);
		});
	});

	describe("getUsers / getProjectUsers", () => {
		it("caches the users list across calls", async () => {
			const getUsers = vi.fn().mockResolvedValue([{ id: 1, name: "Alice" }]);
			const backlog = wrapBacklogWithCache(fakeTarget({ getUsers }) as unknown as Backlog, memoryCache());

			await backlog.getUsers();
			await backlog.getUsers();

			expect(getUsers).toHaveBeenCalledTimes(1);
		});

		it("caches project users per project", async () => {
			const getProjectUsers = vi.fn().mockResolvedValue([{ id: 1, name: "Alice" }]);
			const backlog = wrapBacklogWithCache(fakeTarget({ getProjectUsers }) as unknown as Backlog, memoryCache());

			await backlog.getProjectUsers("DEMO");
			await backlog.getProjectUsers("DEMO");
			await backlog.getProjectUsers("OTHER");

			expect(getProjectUsers).toHaveBeenCalledTimes(2);
		});
	});

	describe("patchIssue", () => {
		it("write-throughs the updated issue and a later getIssue is a cache hit", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Old" });
			const patchIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "New", statusId: 2 });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue, patchIssue }) as unknown as Backlog, memoryCache());

			await backlog.patchIssue("DEMO-1", { statusId: 2 });
			const result = await backlog.getIssue("DEMO-1");

			expect(result).toEqual({ id: 101, issueKey: "DEMO-1", summary: "New", statusId: 2 });
			expect(getIssue).not.toHaveBeenCalled();
		});

		it("refreshes a previously cached entry read under a different alias", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Old" });
			const patchIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "New" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue, patchIssue }) as unknown as Backlog, memoryCache());

			// Cache the entry under the numeric-id alias first.
			await backlog.getIssue(101);
			// Update via the issueKey alias.
			await backlog.patchIssue("DEMO-1", { summary: "New" });
			// Reading via the numeric-id alias must reflect the update, not the stale cached value.
			const result = await backlog.getIssue(101);

			expect(result).toEqual({ id: 101, issueKey: "DEMO-1", summary: "New" });
			expect(getIssue).toHaveBeenCalledTimes(1);
		});
	});

	describe("postIssue", () => {
		it("write-throughs the created issue", async () => {
			const getIssue = vi.fn();
			const postIssue = vi.fn().mockResolvedValue({ id: 202, issueKey: "DEMO-2", summary: "Created" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue, postIssue }) as unknown as Backlog, memoryCache());

			await backlog.postIssue({ projectId: 1, summary: "Created", issueTypeId: 1, priorityId: 1 });
			const result = await backlog.getIssue("DEMO-2");

			expect(result).toEqual({ id: 202, issueKey: "DEMO-2", summary: "Created" });
			expect(getIssue).not.toHaveBeenCalled();
		});
	});

	describe("postIssueComments", () => {
		it("invalidates the cached issue (including its id alias) after a comment is added", async () => {
			const getIssue = vi
				.fn()
				.mockResolvedValueOnce({ id: 101, issueKey: "DEMO-1", summary: "Bug" })
				.mockResolvedValueOnce({ id: 101, issueKey: "DEMO-1", summary: "Bug", updated: "later" });
			const postIssueComments = vi.fn().mockResolvedValue({ id: 5, content: "hi" });
			const backlog = wrapBacklogWithCache(
				fakeTarget({ getIssue, postIssueComments }) as unknown as Backlog,
				memoryCache(),
			);

			await backlog.getIssue("DEMO-1"); // warms the cache under both aliases
			await backlog.postIssueComments("DEMO-1", { content: "hi" });
			await backlog.getIssue(101); // must be a fresh fetch, not the stale id-aliased entry

			expect(getIssue).toHaveBeenCalledTimes(2);
		});
	});

	describe("addDocument / deleteDocument", () => {
		it("write-throughs a created document", async () => {
			const getDocument = vi.fn();
			const addDocument = vi.fn().mockResolvedValue({ id: "doc-9", title: "New" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getDocument, addDocument }) as unknown as Backlog, memoryCache());

			await backlog.addDocument({ projectId: 1, title: "New" });
			const result = await backlog.getDocument("doc-9");

			expect(result).toEqual({ id: "doc-9", title: "New" });
			expect(getDocument).not.toHaveBeenCalled();
		});

		it("invalidates the cached document on delete", async () => {
			const getDocument = vi.fn().mockResolvedValue({ id: "doc-9", title: "Old" });
			const deleteDocument = vi.fn().mockResolvedValue({ id: "doc-9", title: "Old" });
			const backlog = wrapBacklogWithCache(
				fakeTarget({ getDocument, deleteDocument }) as unknown as Backlog,
				memoryCache(),
			);

			await backlog.getDocument("doc-9");
			await backlog.deleteDocument("doc-9");
			await backlog.getDocument("doc-9");

			expect(getDocument).toHaveBeenCalledTimes(2);
		});
	});

	describe("passthrough", () => {
		it("forwards uncached methods to the underlying client, bound correctly", async () => {
			const getMyself = vi.fn().mockResolvedValue({ id: 1, name: "Alice" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getMyself }) as unknown as Backlog, memoryCache());

			const result = await backlog.getMyself();

			expect(result).toEqual({ id: 1, name: "Alice" });
			expect(getMyself).toHaveBeenCalledTimes(1);
		});
	});

	describe("cache errors never mask a successful Backlog call", () => {
		function throwingCache(): EntityCache {
			return {
				get: vi.fn().mockRejectedValue(new Error("storage read failed")),
				set: vi.fn().mockRejectedValue(new Error("storage write failed")),
				delete: vi.fn().mockRejectedValue(new Error("storage delete failed")),
			};
		}

		it("getIssue still returns live data when the cache read throws", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, throwingCache());

			const result = await backlog.getIssue("DEMO-1");

			expect(result).toEqual({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
		});

		it("getIssue does not reject when the post-fetch cache write throws", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, throwingCache());

			await expect(backlog.getIssue("DEMO-1")).resolves.toEqual({ id: 101, issueKey: "DEMO-1", summary: "Bug" });
		});

		it("postIssue returns the created issue even when the write-through cache.set throws", async () => {
			const postIssue = vi.fn().mockResolvedValue({ id: 202, issueKey: "DEMO-2", summary: "Created" });
			const backlog = wrapBacklogWithCache(fakeTarget({ postIssue }) as unknown as Backlog, throwingCache());

			await expect(
				backlog.postIssue({ projectId: 1, summary: "Created", issueTypeId: 1, priorityId: 1 }),
			).resolves.toEqual({ id: 202, issueKey: "DEMO-2", summary: "Created" });
		});

		it("patchIssue returns the updated issue even when the write-through cache.set throws", async () => {
			const patchIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1", summary: "New" });
			const backlog = wrapBacklogWithCache(fakeTarget({ patchIssue }) as unknown as Backlog, throwingCache());

			await expect(backlog.patchIssue("DEMO-1", { summary: "New" })).resolves.toEqual({
				id: 101,
				issueKey: "DEMO-1",
				summary: "New",
			});
		});

		it("postIssueComments returns the created comment even when cache invalidation throws", async () => {
			const postIssueComments = vi.fn().mockResolvedValue({ id: 5, content: "hi" });
			const backlog = wrapBacklogWithCache(fakeTarget({ postIssueComments }) as unknown as Backlog, throwingCache());

			await expect(backlog.postIssueComments("DEMO-1", { content: "hi" })).resolves.toEqual({
				id: 5,
				content: "hi",
			});
		});

		it("addDocument/deleteDocument still return their results when cache writes throw", async () => {
			const addDocument = vi.fn().mockResolvedValue({ id: "doc-9", title: "New" });
			const deleteDocument = vi.fn().mockResolvedValue({ id: "doc-9", title: "New" });
			const backlog = wrapBacklogWithCache(
				fakeTarget({ addDocument, deleteDocument }) as unknown as Backlog,
				throwingCache(),
			);

			await expect(backlog.addDocument({ projectId: 1, title: "New" })).resolves.toEqual({
				id: "doc-9",
				title: "New",
			});
			await expect(backlog.deleteDocument("doc-9")).resolves.toEqual({ id: "doc-9", title: "New" });
		});
	});

	describe("missing id/issueKey guard", () => {
		it("does not throw when a fetched issue is missing its issueKey", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, summary: "No key" });
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, memoryCache());

			await expect(backlog.getIssue("DEMO-1")).resolves.toEqual({ id: 101, summary: "No key" });
		});

		it("does not cache a collision-prone entry when both id and issueKey are missing", async () => {
			const getIssue = vi.fn().mockResolvedValue({ summary: "Degenerate" });
			const cache = memoryCache();
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, cache);

			await backlog.getIssue("DEMO-1");
			await backlog.getIssue("DEMO-1");

			// Neither call could have hit a shared "issue:undefined" cache entry,
			// since nothing is cached for an entity missing both aliases.
			expect(getIssue).toHaveBeenCalledTimes(2);
		});
	});

	describe("fetchedAt race-protection wiring", () => {
		it("passes a fetchedAt timestamp to cache.set on a getIssue miss", async () => {
			const getIssue = vi.fn().mockResolvedValue({ id: 101, issueKey: "DEMO-1" });
			const cache = memoryCache();
			const backlog = wrapBacklogWithCache(fakeTarget({ getIssue }) as unknown as Backlog, cache);

			await backlog.getIssue("DEMO-1");

			expect(cache.set).toHaveBeenCalledWith(expect.any(String), expect.anything(), expect.any(Number));
		});

		it("passes a fetchedAt timestamp to cache.set on a getDocument miss", async () => {
			const getDocument = vi.fn().mockResolvedValue({ id: "doc-1", title: "Notes" });
			const cache = memoryCache();
			const backlog = wrapBacklogWithCache(fakeTarget({ getDocument }) as unknown as Backlog, cache);

			await backlog.getDocument("doc-1");

			expect(cache.set).toHaveBeenCalledWith(expect.any(String), expect.anything(), expect.any(Number));
		});
	});
});
