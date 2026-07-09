import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("createDurableObjectEntityCache", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns undefined on a miss", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage());
		expect(await cache.get("issue:DEMO-1")).toBeUndefined();
	});

	it("returns the stored value on a hit", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage());
		await cache.set(issueKey("DEMO-1"), { id: 1, issueKey: "DEMO-1" });
		expect(await cache.get(issueKey("DEMO-1"))).toEqual({ id: 1, issueKey: "DEMO-1" });
	});

	it("returns undefined after delete", async () => {
		const cache = createDurableObjectEntityCache(fakeStorage());
		await cache.set(documentKey("doc-1"), { id: "doc-1" });
		await cache.delete(documentKey("doc-1"));
		expect(await cache.get(documentKey("doc-1"))).toBeUndefined();
	});

	it("expires an entry once the TTL has elapsed", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const cache = createDurableObjectEntityCache(fakeStorage(), 1_000);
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
		const cache = createDurableObjectEntityCache(storage, 1_000);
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
});
