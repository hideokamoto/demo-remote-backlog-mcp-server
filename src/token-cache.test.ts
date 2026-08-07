import { describe, expect, it, vi } from "vitest";
import { createTokenCache, type CachedTokens } from "./token-cache.js";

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

const FRESH: CachedTokens = {
	accessToken: "fresh-access",
	refreshToken: "fresh-refresh",
	expiresAt: Date.now() + 3_600_000,
};

const EXPIRED: CachedTokens = {
	accessToken: "expired-access",
	refreshToken: "expired-refresh",
	expiresAt: Date.now() - 1_000,
};

describe("createTokenCache", () => {
	it("returns the seed's access token directly when it is still fresh and nothing is cached", async () => {
		const refresh = vi.fn();
		const cache = createTokenCache(fakeStorage(), refresh);

		const token = await cache.getValidAccessToken(FRESH);

		expect(token).toBe(FRESH.accessToken);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("prefers a cached token in storage over an older seed (the common case: an ongoing session whose token has since been refreshed)", async () => {
		const storage = fakeStorage();
		const cachedTokens: CachedTokens = {
			accessToken: "stored-access",
			refreshToken: "stored-refresh",
			expiresAt: Date.now() + 7_200_000, // refreshed more recently than the seed below
		};
		await storage.put("backlog:tokens", cachedTokens);
		const refresh = vi.fn();
		const cache = createTokenCache(storage, refresh);

		const token = await cache.getValidAccessToken(FRESH);

		expect(token).toBe("stored-access");
		expect(refresh).not.toHaveBeenCalled();
	});

	it("prefers a fresher seed over a stale cached token — a re-login on another client must not be shadowed by an older cached entry", async () => {
		const storage = fakeStorage();
		const staleCached: CachedTokens = {
			accessToken: "stale-stored-access",
			refreshToken: "stale-stored-refresh",
			expiresAt: Date.now() - 500_000, // long-expired, e.g. from a session that was never revisited
		};
		await storage.put("backlog:tokens", staleCached);
		const freshLogin: CachedTokens = {
			accessToken: "new-login-access",
			refreshToken: "new-login-refresh",
			expiresAt: Date.now() + 3_600_000,
		};
		const refresh = vi.fn();
		const cache = createTokenCache(storage, refresh);

		const token = await cache.getValidAccessToken(freshLogin);

		expect(token).toBe("new-login-access");
		expect(refresh).not.toHaveBeenCalled();
	});

	it("refreshes when the current token is expired, and persists the result", async () => {
		const storage = fakeStorage();
		const refreshed: CachedTokens = {
			accessToken: "new-access",
			refreshToken: "new-refresh",
			expiresAt: Date.now() + 3_600_000,
		};
		const refresh = vi.fn(async (refreshToken: string) => {
			expect(refreshToken).toBe(EXPIRED.refreshToken);
			return refreshed;
		});
		const cache = createTokenCache(storage, refresh);

		const token = await cache.getValidAccessToken(EXPIRED);

		expect(token).toBe("new-access");
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(await storage.get("backlog:tokens")).toEqual(refreshed);
	});

	it("refreshes when the token is within the expiry skew window, not just fully expired", async () => {
		const storage = fakeStorage();
		const almostExpired: CachedTokens = {
			accessToken: "soon-to-expire",
			refreshToken: "soon-refresh",
			expiresAt: Date.now() + 30_000, // inside the 60s skew window
		};
		const refreshed: CachedTokens = {
			accessToken: "renewed-access",
			refreshToken: "renewed-refresh",
			expiresAt: Date.now() + 3_600_000,
		};
		const refresh = vi.fn(async () => refreshed);
		const cache = createTokenCache(storage, refresh);

		const token = await cache.getValidAccessToken(almostExpired);

		expect(token).toBe("renewed-access");
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("collapses concurrent refreshes into a single in-flight request", async () => {
		const storage = fakeStorage();
		let resolveRefresh!: (tokens: CachedTokens) => void;
		const refresh = vi.fn(
			() =>
				new Promise<CachedTokens>((resolve) => {
					resolveRefresh = resolve;
				}),
		);
		const cache = createTokenCache(storage, refresh);

		const call1 = cache.getValidAccessToken(EXPIRED);
		const call2 = cache.getValidAccessToken(EXPIRED);

		// Let both calls run up to (and block on) the in-flight refresh before
		// resolving it, so the single in-flight promise is actually shared. Poll
		// rather than a fixed number of `Promise.resolve()` ticks, so this stays
		// correct if `getValidAccessToken`'s await depth ever changes.
		await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

		const refreshed: CachedTokens = {
			accessToken: "shared-access",
			refreshToken: "shared-refresh",
			expiresAt: Date.now() + 3_600_000,
		};
		resolveRefresh(refreshed);

		expect(await call1).toBe("shared-access");
		expect(await call2).toBe("shared-access");
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("issues a fresh refresh after a prior one has completed", async () => {
		const storage = fakeStorage();
		const firstRefreshed: CachedTokens = {
			accessToken: "first-access",
			refreshToken: "first-refresh",
			expiresAt: Date.now() - 1, // immediately stale, forces a second refresh
		};
		const secondRefreshed: CachedTokens = {
			accessToken: "second-access",
			refreshToken: "second-refresh",
			expiresAt: Date.now() + 3_600_000,
		};
		const refresh = vi.fn().mockResolvedValueOnce(firstRefreshed).mockResolvedValueOnce(secondRefreshed);
		const cache = createTokenCache(storage, refresh);

		const first = await cache.getValidAccessToken(EXPIRED);
		const second = await cache.getValidAccessToken(EXPIRED);

		expect(first).toBe("first-access");
		expect(second).toBe("second-access");
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it("propagates a refresh failure without caching anything", async () => {
		const storage = fakeStorage();
		const refresh = vi.fn().mockRejectedValueOnce(new Error("upstream refresh failed"));
		const cache = createTokenCache(storage, refresh);

		await expect(cache.getValidAccessToken(EXPIRED)).rejects.toThrow("upstream refresh failed");
		expect(await storage.get("backlog:tokens")).toBeUndefined();
	});
});
