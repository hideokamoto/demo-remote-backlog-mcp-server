/**
 * A cache for whole Backlog entities, stored in a Durable Object's storage
 * AND namespaced by the authenticated userId (`scope`).
 *
 * The backing Durable Object (`UserStateDO`) is addressed per-user — the
 * Worker resolves it with `idFromName("user:<userId>")` from the OAuth props
 * that are re-verified on every request — and every entry is additionally
 * keyed by `scope` (`user:<userId>`, mirroring the existing
 * `userPrefsKey(userId)` convention in `src/user-prefs.ts`) as defense in
 * depth, so that a lookup made under one identity can never return data
 * cached under a different one even if a stub were ever mis-addressed.
 *
 * This is a deliberate choice over the Cloudflare Cache API (`caches.default`):
 * the Cache API is shared per-colo across every session that lands on that
 * colo, so a synthetic-URL cache key would risk serving one authenticated
 * user's Backlog data to a completely unrelated request outright. Durable
 * Object storage does not have that particular failure mode.
 *
 * Historical note: under the previous `McpAgent`-based server, the Durable
 * Object was addressed by a client-supplied `mcp-session-id`, which left a
 * residual risk of a warm instance serving a stale identity. The stateless
 * MCP SDK v2 architecture closed that hole — identity now comes exclusively
 * from the verified per-request auth context, and the DO address is derived
 * from it.
 *
 * The cache always stores the FULL entity, never a projected subset. Field
 * projection happens after the cache read (see `shapeResult` in tools.ts),
 * which is what lets a later "give me more/different fields" call for the
 * same entity skip the Backlog API round-trip entirely.
 */

export interface EntityCache {
	get<T>(key: string): Promise<T | undefined>;
	/**
	 * Caches `data` under `key`. Pass `fetchedAt` — the timestamp captured
	 * *before* the underlying fetch that produced `data` was started — for any
	 * write that follows a cache-miss fetch; this closes a race where a slow
	 * in-flight read resolves and re-caches a value *after* a concurrent
	 * `delete()` has already invalidated that same key, which would otherwise
	 * silently resurrect stale data. Writes that aren't racing a concurrent
	 * fetch (e.g. write-through after a mutation) can omit it.
	 */
	set(key: string, data: unknown, fetchedAt?: number): Promise<void>;
	delete(key: string): Promise<void>;
}

interface Entry {
	data: unknown;
	cachedAt: number;
}

interface Tombstone {
	tombstone: true;
	deletedAt: number;
}

type StoredValue = Entry | Tombstone;

const isTombstone = (value: StoredValue): value is Tombstone => (value as Tombstone).tombstone === true;

const PREFIX = "entcache:";

/**
 * Default time-to-live: long enough that a follow-up "give me more fields"
 * call within the same reasoning turn is a guaranteed hit, short enough to
 * bound staleness from edits made outside this session. Writes made through
 * this session invalidate/refresh entries explicitly, so the TTL is only a
 * backstop against out-of-band changes.
 *
 * This TTL is also the accepted upper bound on how long a cached read can
 * keep succeeding after the underlying Backlog authorization for it was
 * revoked (e.g. the user was removed from a project): unlike a live API
 * call, a cache hit does not re-check Backlog. This is a deliberate,
 * explicit trade-off of the caching feature itself, not an oversight — treat
 * `DEFAULT_ENTITY_CACHE_TTL_MS` as this server's stated revocation-latency
 * SLA, and lower it if that window is too wide for a given deployment.
 */
export const DEFAULT_ENTITY_CACHE_TTL_MS = 60_000;

/**
 * Builds an {@link EntityCache} backed by Durable Object storage, namespaced
 * by `scope` (pass `user:<userId>`; see the module doc comment for why).
 * Entries carry a timestamp and are treated as expired (and evicted) on read
 * once `ttlMs` has elapsed.
 *
 * `delete()` writes a tombstone rather than removing the storage key outright,
 * so a `set()` that started before the delete (and is still in flight)
 * can be told to skip its write instead of resurrecting the just-invalidated
 * value — see the `fetchedAt` parameter on `set()`.
 *
 * Eviction is lazy and per-key: an expired entry (or tombstone) is only
 * deleted from storage the next time its own key is read. An issue is cached
 * under two keys (its numeric id and its issueKey); if a session only ever
 * reads it back via one alias, the other alias's entry is never re-read and
 * so is never evicted — it lingers in storage past its TTL (stale but
 * harmless, since nothing reads it back without going through the freshness
 * check first). This is an accepted trade-off for a per-session cache rather
 * than a correctness bug: the alternative (an active sweep) isn't worth the
 * complexity here.
 */
export function createDurableObjectEntityCache(
	storage: DurableObjectStorage,
	scope: string,
	ttlMs: number = DEFAULT_ENTITY_CACHE_TTL_MS,
): EntityCache {
	const storageKey = (key: string) => `${PREFIX}${scope}:${key}`;

	return {
		async get<T>(key: string): Promise<T | undefined> {
			const raw = await storage.get<StoredValue>(storageKey(key));
			if (!raw) return undefined;
			const recordedAt = isTombstone(raw) ? raw.deletedAt : raw.cachedAt;
			if (Date.now() - recordedAt > ttlMs) {
				await storage.delete(storageKey(key));
				return undefined;
			}
			return isTombstone(raw) ? undefined : (raw.data as T);
		},
		async set(key: string, data: unknown, fetchedAt?: number): Promise<void> {
			if (fetchedAt !== undefined) {
				const existing = await storage.get<StoredValue>(storageKey(key));
				if (existing && isTombstone(existing) && existing.deletedAt >= fetchedAt) {
					// A concurrent invalidation happened at-or-after this fetch began
					// (millisecond ties count as "may have raced," since Date.now()
					// can't distinguish them) — writing now would resurrect data we
					// can't be sure is still current.
					return;
				}
			}
			await storage.put(storageKey(key), { data, cachedAt: Date.now() } satisfies Entry);
		},
		async delete(key: string): Promise<void> {
			await storage.put(storageKey(key), { tombstone: true, deletedAt: Date.now() } satisfies Tombstone);
		},
	};
}

// ── Canonical cache-key builders ────────────────────────────────────────────
// Keyed by entity type + identifier ONLY — never by the requested field set,
// since the cache holds the whole entity and projection happens after the read.
// (The userId `scope` namespace is applied separately, inside
// `createDurableObjectEntityCache`.)

export const issueKey = (idOrKey: string | number): string => `issue:${idOrKey}`;
export const documentKey = (id: string): string => `document:${id}`;
export const usersKey = (): string => "users";
export const projectUsersKey = (idOrKey: string | number): string => `projectUsers:${idOrKey}`;
