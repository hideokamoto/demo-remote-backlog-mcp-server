import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createDurableObjectEntityCache,
	documentKey,
	issueKey,
	projectUsersKey,
	usersKey,
} from "./entity-cache.js";

/** Minimal in-memory stand-in for the slice of DurableObjectStorage the cache uses. */
function fakeStorage(): DurableObjectStorage {
	const store = new Map<string, unknown>();
	return {
		get: vi.fn(async (key: string) => store.get(key)),
		put: vi.fn(async (key: string, value: unknown) => {
			store.set(key, value);
		}),
		delete: vi.fn(async (key: string) => store.delete(key)),
	} as unknown as DurableObjectStorage;
}

const SCOPE = "user:1";

describe("createDurableObjectEntityCache", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns undefined on a miss", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
		expect(await cache.get("issue:DEMO-1")).toBeUndefined();
	});

	it("returns the stored value on a hit", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
		await cache.set(issueKey("DEMO-1"), { id: 1, issueKey: "DEMO-1" });
		expect(await cache.get(issueKey("DEMO-1"))).toEqual({ id: 1, issueKey: "DEMO-1" });
	});

	it("returns undefined after delete", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
		await cache.set(documentKey("doc-1"), { id: "doc-1" });
		await cache.delete(documentKey("doc-1"));
		expect(await cache.get(documentKey("doc-1"))).toBeUndefined();
	});

	it("expires an entry once the TTL has elapsed", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE, 1_000);
		await cache.set(usersKey(), [{ id: 1 }]);
		vi.setSystemTime(500);
		expect(await cache.get(usersKey())).toEqual([{ id: 1 }]);
		vi.setSystemTime(1_001);
		expect(await cache.get(usersKey())).toBeUndefined();
	});

	it("evicts the entry from storage once expired", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const storage = fakeStorage();
		const cache = createDurableObjectEntityCache(storage, SCOPE, 1_000);
		await cache.set(projectUsersKey("DEMO"), [{ id: 1 }]);
		vi.setSystemTime(2_000);
		await cache.get(projectUsersKey("DEMO"));
		expect(storage.delete).toHaveBeenCalledWith(expect.stringContaining("projectUsers:DEMO"));
	});

	it("key builders encode entity type and identifier", () => {
		expect(issueKey("DEMO-1")).toBe("issue:DEMO-1");
		expect(issueKey(123)).toBe("issue:123");
		expect(documentKey("01234567-89ab-7def-0123-456789abcdef")).toBe(
			"document:01234567-89ab-7def-0123-456789abcdef",
		);
		expect(usersKey()).toBe("users");
		expect(projectUsersKey("DEMO")).toBe("projectUsers:DEMO");
	});

	describe("scope namespacing", () => {
		it("never returns a hit for the same entity key cached under a different scope", async () => {
			const storage = fakeStorage();
			const cacheA = createDurableObjectEntityCache(storage, "user:1");
			const cacheB = createDurableObjectEntityCache(storage, "user:2");
			await cacheA.set(issueKey("DEMO-1"), { id: 1, owner: "A" });
			expect(await cacheB.get(issueKey("DEMO-1"))).toBeUndefined();
			expect(await cacheA.get(issueKey("DEMO-1"))).toEqual({ id: 1, owner: "A" });
		});

		it("a delete in one scope does not affect the same key in another scope", async () => {
			const storage = fakeStorage();
			const cacheA = createDurableObjectEntityCache(storage, "user:1");
			const cacheB = createDurableObjectEntityCache(storage, "user:2");
			await cacheA.set(usersKey(), [{ id: 1 }]);
			await cacheB.set(usersKey(), [{ id: 2 }]);
			await cacheA.delete(usersKey());
			expect(await cacheA.get(usersKey())).toBeUndefined();
			expect(await cacheB.get(usersKey())).toEqual([{ id: 2 }]);
		});
	});

	describe("fetchedAt race protection (TOCTOU)", () => {
		it("skips a set() whose fetchedAt predates a concurrent delete()", async () => {
			const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
			const fetchedAt = Date.now();
			// A concurrent invalidation (e.g. postIssueComments) happens after the
			// slow read's fetch started but before it resolves and tries to cache.
			await cache.delete(issueKey("DEMO-1"));
			await cache.set(issueKey("DEMO-1"), { id: 1, stale: true }, fetchedAt);
			expect(await cache.get(issueKey("DEMO-1"))).toBeUndefined();
		});

		it("accepts a set() whose fetchedAt postdates the last delete()", async () => {
			const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
			await cache.delete(issueKey("DEMO-1"));
			const fetchedAt = Date.now() + 1;
			await cache.set(issueKey("DEMO-1"), { id: 1, fresh: true }, fetchedAt);
			expect(await cache.get(issueKey("DEMO-1"))).toEqual({ id: 1, fresh: true });
		});

		it("without a fetchedAt, set() always writes (no race protection requested)", async () => {
			const cache = createDurableObjectEntityCache(fakeStorage(), SCOPE);
			await cache.delete(issueKey("DEMO-1"));
			await cache.set(issueKey("DEMO-1"), { id: 1 });
			expect(await cache.get(issueKey("DEMO-1"))).toEqual({ id: 1 });
		});
	});
});
