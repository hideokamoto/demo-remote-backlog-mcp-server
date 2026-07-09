/**
 * A per-session cache for whole Backlog entities.
 *
 * The MCP agent (`MyMCP`) is a per-session Durable Object, so backing this
 * cache with `this.ctx.storage` scopes every cached entity to a single
 * authenticated user. That is a deliberate choice over the Cloudflare Cache
 * API (`caches.default`): the Cache API is shared per-colo across every
 * session that lands on that colo, so a synthetic-URL cache key would risk
 * serving one authenticated user's Backlog data to a different user. Durable
 * Object storage is already trusted for the same reason to hold OAuth tokens
 * (see `TOKENS_STORAGE_KEY` in index.ts).
 *
 * The cache always stores the FULL entity, never a projected subset. Field
 * projection happens after the cache read (see `shapeResult` in tools.ts),
 * which is what lets a later "give me more/different fields" call for the
 * same entity skip the Backlog API round-trip entirely.
 */

export interface EntityCache {
	get<T>(key: string): Promise<T | undefined>;
	set(key: string, data: unknown): Promise<void>;
	delete(key: string): Promise<void>;
}

interface Entry {
	data: unknown;
	cachedAt: number;
}

const PREFIX = "entcache:";

/**
 * Default time-to-live: long enough that a follow-up "give me more fields"
 * call within the same reasoning turn is a guaranteed hit, short enough to
 * bound staleness from edits made outside this session. Writes made through
 * this session invalidate/refresh entries explicitly, so the TTL is only a
 * backstop against out-of-band changes.
 */
export const DEFAULT_ENTITY_CACHE_TTL_MS = 60_000;

/**
 * Builds an {@link EntityCache} backed by Durable Object storage. Entries
 * carry a timestamp and are treated as expired (and evicted) on read once
 * `ttlMs` has elapsed.
 *
 * Eviction is lazy and per-key: an expired entry is only deleted from storage
 * the next time its own key is read. An issue is cached under two keys (its
 * numeric id and its issueKey); if a session only ever reads it back via one
 * alias, the other alias's entry is never re-read and so is never evicted —
 * it lingers in storage past its TTL (stale but harmless, since nothing reads
 * it back without going through the freshness check first). This is an
 * accepted trade-off for a per-session cache rather than a correctness bug:
 * the alternative (an active sweep) isn't worth the complexity here.
 */
export function createDurableObjectEntityCache(
	storage: DurableObjectStorage,
	ttlMs: number = DEFAULT_ENTITY_CACHE_TTL_MS,
): EntityCache {
	return {
		async get<T>(key: string): Promise<T | undefined> {
			const entry = await storage.get<Entry>(PREFIX + key);
			if (!entry) return undefined;
			if (Date.now() - entry.cachedAt > ttlMs) {
				await storage.delete(PREFIX + key);
				return undefined;
			}
			return entry.data as T;
		},
		async set(key: string, data: unknown): Promise<void> {
			await storage.put(PREFIX + key, { data, cachedAt: Date.now() } satisfies Entry);
		},
		async delete(key: string): Promise<void> {
			await storage.delete(PREFIX + key);
		},
	};
}

// ── Canonical cache-key builders ────────────────────────────────────────────
// Keyed by entity type + identifier ONLY — never by the requested field set,
// since the cache holds the whole entity and projection happens after the read.

export const issueKey = (idOrKey: string | number): string => `issue:${idOrKey}`;
export const documentKey = (id: string): string => `document:${id}`;
export const usersKey = (): string => "users";
export const projectUsersKey = (idOrKey: string | number): string => `projectUsers:${idOrKey}`;
