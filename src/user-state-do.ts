import { DurableObject } from "cloudflare:workers";
import { createDurableObjectEntityCache, type EntityCache } from "./entity-cache";
import { refreshUpstreamAuthToken } from "./utils";

// Refresh the access token this many milliseconds before it actually expires,
// to avoid races where a token expires mid-request.
const TOKEN_EXPIRY_SKEW_MS = 60_000;

// Shape of the token set we keep in Durable Object storage after a refresh.
type CachedTokens = {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
};

/**
 * The token set carried inside the MCP access token's props. It is immutable
 * for the life of the issued MCP token, so it only serves as the *seed* for
 * this Durable Object's token cache — once Backlog rotates the refresh token,
 * the rotated set in storage is the source of truth.
 */
export type TokenSeed = CachedTokens;

const TOKENS_STORAGE_KEY = "backlog:tokens";

/**
 * Per-user state for the stateless MCP server: the upstream Backlog token set
 * (refreshed here, behind a single-flight lock) and the entity cache.
 *
 * One instance exists per authenticated Backlog user — the Worker addresses it
 * with `idFromName("user:<userId>")` where the userId comes from the verified
 * OAuth props of the request. Unlike the previous `McpAgent`-backed design,
 * the instance is never addressed by a client-supplied `mcp-session-id`, so a
 * leaked/reused session id can no longer route one user's request to another
 * user's state.
 */
export class UserStateDO extends DurableObject<Env> {
	private refreshInFlight: Promise<CachedTokens> | null = null;

	/**
	 * Returns a valid Backlog access token, refreshing it via the refresh token
	 * when the current one is expired (or about to expire).
	 *
	 * `seed` is the token set minted at OAuth time (from the request's props);
	 * it is only used until a refresh happens, after which the rotated tokens
	 * cached in Durable Object storage take precedence across all sessions of
	 * this user.
	 */
	async getValidAccessToken(seed: TokenSeed): Promise<string> {
		const cached = await this.ctx.storage.get<CachedTokens>(TOKENS_STORAGE_KEY);
		const current: CachedTokens = cached ?? seed;

		if (current.expiresAt - TOKEN_EXPIRY_SKEW_MS > Date.now()) {
			return current.accessToken;
		}

		// Token expired (or close to it): refresh it. Use a single in-flight refresh
		// so concurrent requests don't race and invalidate each other's rotated
		// refresh token.
		if (!this.refreshInFlight) {
			this.refreshInFlight = this.refreshAccessToken(current.refreshToken).finally(() => {
				this.refreshInFlight = null;
			});
		}
		const refreshed = await this.refreshInFlight;
		return refreshed.accessToken;
	}

	private async refreshAccessToken(refreshToken: string): Promise<CachedTokens> {
		const [tokens, errResponse] = await refreshUpstreamAuthToken({
			client_id: this.env.BACKLOG_CLIENT_ID,
			client_secret: this.env.BACKLOG_CLIENT_SECRET,
			refresh_token: refreshToken,
			upstream_url: `https://${this.env.BACKLOG_HOST}/api/v2/oauth2/token`,
		});
		if (errResponse) {
			throw new Error("Failed to refresh Backlog access token");
		}

		const refreshed: CachedTokens = {
			accessToken: tokens.accessToken,
			expiresAt: Date.now() + tokens.expiresIn * 1000,
			refreshToken: tokens.refreshToken,
		};
		await this.ctx.storage.put(TOKENS_STORAGE_KEY, refreshed);
		return refreshed;
	}

	// ── Entity cache RPC ───────────────────────────────────────────────────────
	// Thin RPC surface over the same storage-backed cache the McpAgent version
	// used. `scope` stays part of every key (`user:<userId>`) as defense in
	// depth, even though this object is already addressed per-user.

	private cacheFor(scope: string): EntityCache {
		return createDurableObjectEntityCache(this.ctx.storage, scope);
	}

	async entityGet(scope: string, key: string): Promise<unknown> {
		return this.cacheFor(scope).get(key);
	}

	async entitySet(scope: string, key: string, data: unknown, fetchedAt?: number): Promise<void> {
		return this.cacheFor(scope).set(key, data, fetchedAt);
	}

	async entityDelete(scope: string, key: string): Promise<void> {
		return this.cacheFor(scope).delete(key);
	}
}
