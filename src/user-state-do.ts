import { DurableObject } from "cloudflare:workers";
import { createDurableObjectEntityCache, type EntityCache } from "./entity-cache";
import { createTokenCache, type CachedTokens, type TokenSeed } from "./token-cache";
import { refreshUpstreamAuthToken } from "./utils";

export type { TokenSeed } from "./token-cache";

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
 *
 * This class is intentionally a thin wrapper: the actual token-refresh and
 * entity-cache logic lives in `token-cache.ts` / `entity-cache.ts`, which only
 * depend on the `DurableObjectStorage` type and are unit-tested with a fake
 * storage. `UserStateDO` itself can't be imported into this repo's plain-Node
 * vitest setup (it pulls in `cloudflare:workers`, which only exists in
 * workerd), so keeping it free of any logic beyond plumbing is what keeps
 * that logic covered by tests despite the wrapper not being directly testable.
 */
export class UserStateDO extends DurableObject<Env> {
	// `#`-prefixed (true JS private, not just TypeScript `private`) so these
	// aren't reachable through a `DurableObjectStub<UserStateDO>` — Cloudflare
	// Workers RPC only hides genuinely private class members from callers, not
	// TypeScript-only `private`; see
	// https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/.
	readonly #tokenCache = createTokenCache(this.ctx.storage, (refreshToken) => this.#refreshAccessToken(refreshToken));

	async getValidAccessToken(seed: TokenSeed): Promise<string> {
		return this.#tokenCache.getValidAccessToken(seed);
	}

	async #refreshAccessToken(refreshToken: string): Promise<CachedTokens> {
		const [tokens, errResponse] = await refreshUpstreamAuthToken({
			client_id: this.env.BACKLOG_CLIENT_ID,
			client_secret: this.env.BACKLOG_CLIENT_SECRET,
			refresh_token: refreshToken,
			upstream_url: `https://${this.env.BACKLOG_HOST}/api/v2/oauth2/token`,
		});
		if (errResponse) {
			throw new Error("Failed to refresh Backlog access token");
		}

		return {
			accessToken: tokens.accessToken,
			expiresAt: Date.now() + tokens.expiresIn * 1000,
			refreshToken: tokens.refreshToken,
		};
	}

	// ── Entity cache RPC ───────────────────────────────────────────────────────
	// Thin RPC surface over the same storage-backed cache the McpAgent version
	// used. `scope` stays part of every key (`user:<userId>`) as defense in
	// depth, even though this object is already addressed per-user.

	#cacheFor(scope: string): EntityCache {
		return createDurableObjectEntityCache(this.ctx.storage, scope);
	}

	async entityGet(scope: string, key: string): Promise<unknown> {
		return this.#cacheFor(scope).get(key);
	}

	async entitySet(scope: string, key: string, data: unknown, fetchedAt?: number): Promise<void> {
		return this.#cacheFor(scope).set(key, data, fetchedAt);
	}

	async entityDelete(scope: string, key: string): Promise<void> {
		return this.#cacheFor(scope).delete(key);
	}
}
