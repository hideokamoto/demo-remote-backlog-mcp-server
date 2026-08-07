/**
 * Token-refresh logic for the per-user Durable Object, factored out of
 * `UserStateDO` so it can be unit-tested without importing `cloudflare:workers`
 * (mirrors the split between `entity-cache.ts`'s storage-interface-only logic
 * and its DO wiring — see that module for why `UserStateDO` itself isn't
 * directly testable in this repo's plain-Node vitest setup).
 *
 * Depends only on the `DurableObjectStorage` type (structurally satisfied by
 * a fake in tests) and an injected `refresh` function — no Backlog/env
 * coupling here.
 */

// Refresh the access token this many milliseconds before it actually expires,
// to avoid races where a token expires mid-request.
const TOKEN_EXPIRY_SKEW_MS = 60_000;

// Shape of the token set we keep in Durable Object storage after a refresh.
export type CachedTokens = {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
};

/**
 * The token set carried inside the MCP access token's props. It is immutable
 * for the life of the issued MCP token, so it only serves as the *seed* for
 * the token cache — once Backlog rotates the refresh token, the rotated set
 * in storage is the source of truth.
 */
export type TokenSeed = CachedTokens;

const TOKENS_STORAGE_KEY = "backlog:tokens";

export interface TokenCache {
	/**
	 * Returns a valid access token, refreshing it via `refresh` when the
	 * current one is expired (or about to expire). `seed` is only used until
	 * the first refresh happens; afterwards the rotated tokens in storage take
	 * precedence.
	 */
	getValidAccessToken(seed: TokenSeed): Promise<string>;
}

/**
 * Builds a {@link TokenCache} backed by Durable Object storage, with
 * concurrent refreshes collapsed into a single in-flight request so they
 * don't race and invalidate each other's rotated refresh token.
 *
 * `refresh` performs the actual upstream token exchange; it is injected so
 * this module has no dependency on Backlog, `env`, or the Workers runtime.
 */
export function createTokenCache(
	storage: DurableObjectStorage,
	refresh: (refreshToken: string) => Promise<CachedTokens>,
): TokenCache {
	let refreshInFlight: Promise<CachedTokens> | null = null;

	return {
		async getValidAccessToken(seed: TokenSeed): Promise<string> {
			const cached = await storage.get<CachedTokens>(TOKENS_STORAGE_KEY);
			const current: CachedTokens = cached ?? seed;

			if (current.expiresAt - TOKEN_EXPIRY_SKEW_MS > Date.now()) {
				return current.accessToken;
			}

			if (!refreshInFlight) {
				refreshInFlight = refresh(current.refreshToken)
					.then(async (refreshed) => {
						await storage.put(TOKENS_STORAGE_KEY, refreshed);
						return refreshed;
					})
					.finally(() => {
						refreshInFlight = null;
					});
			}
			const refreshed = await refreshInFlight;
			return refreshed.accessToken;
		},
	};
}
