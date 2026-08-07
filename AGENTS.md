# Cloudflare Workers

STOP. Your knowledge of Cloudflare Workers APIs and limits may be outdated. Always retrieve current documentation before any Workers, KV, R2, D1, Durable Objects, Queues, Vectorize, AI, or Agents SDK task.

## Docs

- https://developers.cloudflare.com/workers/
- MCP: `https://docs.mcp.cloudflare.com/mcp`

For all limits and quotas, retrieve from the product's `/platform/limits/` page. eg. `/workers/platform/limits`

## Commands

| Command | Purpose |
|---------|---------|
| `npx wrangler dev` | Local development |
| `npx wrangler deploy` | Deploy to Cloudflare |
| `npx wrangler types` | Generate TypeScript types |

Run `wrangler types` after changing bindings in wrangler.jsonc.

## Node.js Compatibility

https://developers.cloudflare.com/workers/runtime-apis/nodejs/

## Errors

- **Error 1102** (CPU/Memory exceeded): Retrieve limits from `/workers/platform/limits/`
- **All errors**: https://developers.cloudflare.com/workers/observability/errors/

## Product Docs

Retrieve API references and limits from:
`/kv/` · `/r2/` · `/d1/` · `/durable-objects/` · `/queues/` · `/vectorize/` · `/workers-ai/` · `/agents/`

## Best Practices (conditional)

If the application uses Durable Objects or Workflows, refer to the relevant best practices:

- Durable Objects: https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/
- Workflows: https://developers.cloudflare.com/workflows/build/rules-of-workflows/

## MCP Tool Annotations (REQUIRED for every tool)

Every tool this server exposes MUST carry MCP [tool annotations](https://modelcontextprotocol.io/specification/server/tools#annotations).
Clients (e.g. Claude's permission UI) use them to group tools into "read-only"
vs "write/delete" categories. A tool without annotations falls into an
ungrouped "other tools" bucket and cannot be governed by category.

### Where annotations live

- Registry tools: defined in `src/tools.ts` via `defineTool({ ..., annotations })`.
  `ToolDef` carries a required `annotations: ToolAnnotations` field.
- Registration in `src/index.ts` passes them through the 4th argument of the
  SDK's `this.server.tool(name, description, schema, annotations, cb)` overload —
  both the generic loop and the inline `getIssues`/`getDocuments`/`getDocumentTree`
  registrations.
- Inline preference tools (`get_preferences`, `set_preference`, `clear_preference`)
  are registered directly in `index.ts` and set their annotations there.

### Classification rules (apply by semantics)

| Operation                       | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|---------------------------------|--------------|-----------------|----------------|---------------|
| get / list / report / summarize | `true`       | `false`         | —              | see note      |
| post / add (create)             | `false`      | `false`         | —              | `true`        |
| patch / set (update)            | `false`      | `false`         | `true`         | `true`        |
| delete / clear                  | `false`      | `true`          | `true`         | `true`        |

- `openWorldHint: true` for tools that hit the external Backlog API; `false` for
  preference tools that only touch Cloudflare KV.

### When adding a NEW tool

1. Add the `annotations` object — this is not optional.
2. Add/extend a case in `src/tools.annotations.test.ts` (registry tools are
   covered by a test asserting every entry has annotations + the right hints).
3. Run `npm run typecheck && npm test` before committing.

## Field projection (`fields` / `full`) and the entity cache

The heaviest read tools (`getIssue`, `getUsers`, `getProjectUsers`,
`getIssueComments`, `getNotifications`, `getDocument`, `get_user_activities`,
`get_issue_with_comments`) return a curated **lean** subset of top-level
fields by default, instead of the full Backlog API response, to keep MCP tool
responses token-efficient. Callers can override this per-call:

- `fields: string[]` — return only these top-level fields instead of the lean default.
- `full: true` — return every field (bypasses both the lean default and `fields`).

`get_issue_with_comments` applies `fields`/`full` to both the issue and every
comment in its response (the same field list against both `LEAN.issue` and
`LEAN.comment` respectively).

This is implemented in `src/tools.ts`:
- `LEAN` holds the curated field set per entity type; `leanNote(leanFields)`
  generates each tool's description text from that same list, so the
  description can't drift out of sync with the actual fields (as opposed to
  hand-copying the list into prose).
- `projectFields(data, fields)` applies a top-level `just-pick` projection
  (arrays are projected element-wise). `just-pick` only selects top-level
  keys — it does not understand dot paths into nested objects. An explicit
  `fields: []` is treated as "no projection" (same as omitting `fields`
  entirely would be for `projectFields`, though not for `shapeResult` — see
  `resolveFields`), so it returns the full object rather than the lean default.
  Any name in `UNSAFE_FIELD_NAMES` (`__proto__`, `constructor`, `prototype`)
  is filtered out of the requested list before projecting, as defense-in-depth
  against prototype pollution — not currently exploitable (verified directly
  that `just-pick`'s behavior here is a no-op against a plain JSON.parse'd
  Backlog entity), but this removes the safety argument's dependence on that
  implementation detail continuing to hold.
- `resolveFields({fields, full}, leanFields)` resolves the priority
  (`full` > explicit `fields` > `leanFields`); `shapeResult` calls it and
  serialises the result. Reuse `resolveFields`/`projectFields` directly (as
  `get_issue_with_comments` does) when a tool needs to shape more than one
  piece of data into a single response envelope.

Because the cache below always stores the **full** entity, asking for a
different/larger field set on a later call is a pure re-projection — it does
not require another Backlog API call. `fields`/`full` only control which
fields come back, not freshness: a call with `full: true` can still be served
from a cached entity read less than the cache's TTL ago (see below).

### Session-scoped entity cache

`src/entity-cache.ts` + `src/caching-backlog-client.ts` wrap the `Backlog`
client (built in `MyMCP.getBacklogClient()` in `index.ts`) so that reads of
`getIssue`, `getDocument`, `getUsers`, and `getProjectUsers` are served from a
cache after the first fetch, and writes (`patchIssue`, `postIssue`,
`postIssueComments`, `addDocument`, `deleteDocument`) write-through or
invalidate the relevant entry. `getBacklogClient()` is also what the MCP
*resource* handlers use (`backlog://issues/{issueKey}`,
`backlog://documents/{documentId}`), so a resource read and the matching tool
call (e.g. `getIssue`) share the same cache entry — reading one warms the
other.

**Cache operations are always best-effort.** Every cache read/write in
`wrapBacklogWithCache` is wrapped (`safely`/`safeGet`) so a Durable Object
storage error is logged and swallowed rather than propagated: a cache-write
failure must never turn an already-successful Backlog mutation into a
reported tool failure (which would risk the calling agent retrying and
creating a duplicate issue/document), and a cache-read failure must never
turn a would-have-succeeded live fetch into a hard error.

**Cached reads carry a 60-second TTL** (`DEFAULT_ENTITY_CACHE_TTL_MS`). This
bounds two distinct kinds of staleness, not just one:
- *Content* staleness — edits made outside this session (e.g. in the Backlog
  web UI) may not be reflected for up to the TTL.
- *Authorization* staleness — a cache hit does not re-check Backlog at all,
  so if a user's access to a project/issue is revoked, a cached read can keep
  returning that data for up to the TTL where a live call would have
  immediately 403'd. Treat `DEFAULT_ENTITY_CACHE_TTL_MS` as this server's
  explicit, accepted revocation-latency SLA — lower it if that window is too
  wide for a given deployment. `full: true`/`fields` only control which
  fields come back, not whether the underlying read is fresh; there is no
  per-call way to force a live fetch.

**A slow in-flight read cannot resurrect data past a concurrent
invalidation.** `EntityCache.delete` writes a tombstone (rather than removing
the storage key outright) recording *when* the invalidation happened;
`EntityCache.set` accepts an optional `fetchedAt` timestamp (captured before
the read that produced the value being cached) and skips the write if a
tombstone newer than `fetchedAt` exists. `wrapBacklogWithCache`'s four cached
reads all pass `fetchedAt`. Without this, an in-flight `getIssue` that misses
cache, then loses a race with a concurrent `postIssueComments` invalidating
that same issue, could otherwise write its (now-stale) result back into the
cache *after* the invalidation ran.

Issue lookups are cached under both the numeric `id` and the `issueKey`
alias (Backlog issues are addressable by either); writes refresh/invalidate
both, and neither alias is written if the corresponding field
(`issue.id`/`issue.issueKey`) is missing on the entity, to avoid two
different issues ever colliding on the same `"issue:undefined"` key.

**The cache is backed by Durable Object storage** (`this.ctx.storage`), not
the Cloudflare Cache API (`caches.default`). The Cache API is shared per-colo
across every session that lands on that colo, so a synthetic-URL cache key
would risk serving one authenticated user's Backlog data to a completely
unrelated request outright — Durable Object storage doesn't have that
specific failure mode, and every key is additionally namespaced by
`user:<userId>` (`getBacklogClient()` passes `` `user:${this.requireUserId()}` ``
as the cache's `scope`, mirroring the existing `userPrefsKey(userId)`
convention in `src/user-prefs.ts`), so a lookup can never return data cached
under a different identity.

**Known, NOT fully closed residual risk:** this server's Durable Object
instances are addressed by an MCP `mcp-session-id` value the client supplies
on every request after `initialize`. The underlying `agents`/`partyserver`
framework does not verify that a request's bearer-token identity matches the
identity that originally established a given session id, and a warm (already
-started) Durable Object instance does not re-run its identity setup on
every request. If a session id is ever leaked and reused alongside a
*different* user's own valid bearer token, this server may keep operating
under the session's ORIGINAL identity — including its cached OAuth tokens,
which (unlike the entity cache) are **not** TTL'd. The userId-namespacing
above prevents this cache from ever mixing data across two identities it is
aware of, but it cannot detect that `this.props` is itself stale in that
exact scenario. Closing that fully needs either an upstream fix in
`agents`/`partyserver`, or an explicit per-request identity re-verification
step in `MyMCP` — track this as a separate follow-up; do not assume the
namespacing above already solves it.

### When adding a tool that reads/writes a cached entity

1. If it reads an entity type already cached (issue, document, users,
   project users), route it through `backlog.<method>` as usual — the
   `getBacklogClient()`-provided client already caches transparently.
2. If it writes an entity type already cached, add write-through or
   invalidation logic to the relevant `case` in `wrapBacklogWithCache`
   (`src/caching-backlog-client.ts`), wrapped in `safely(...)` so a cache
   failure there can't mask the write's own success, so stale data isn't
   served afterwards.
3. If a new tool should get a lean default, add its field set to `LEAN` in
   `src/tools.ts` and add `fields`/`full` to its schema, shaping its handler's
   result with `shapeResult`. List every field the lean default drops in the
   tool's description (not just the most obvious ones) — a caller with no
   textual cue that a field exists has no reason to ask for it via `fields`.

## MCP Apps (interactive UI)

Three tools render an interactive UI in hosts that support the [MCP Apps
extension](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp)
(`@modelcontextprotocol/ext-apps`) instead of/alongside their plain-text
result: `get_issue_with_comments`, `generate_daily_report`, `getIssues`. A
host without MCP Apps support just gets the tool's normal `content` — nothing
about the tool's own inputs/outputs changes.

- **Where the UI code lives:** `src/apps/<name>/` (`issue-detail/`,
  `daily-report/`, `issue-list/`), each a small vanilla-TS/DOM app (no
  framework) built with the `@modelcontextprotocol/ext-apps` `App` client
  class. Shared helpers (theme sync, HTML escaping, the issue-header
  renderer, base CSS) live in `src/apps/shared/`.
- **Build step:** `npm run build:apps` (`scripts/build-apps.mjs`) bundles
  each app's `index.html` into a single-file HTML bundle under
  `src/apps/dist/<name>/index.html` via Vite + `vite-plugin-singlefile`.
  `src/index.ts` imports those built files as raw strings — Wrangler's
  default esbuild module rules already treat `**/*.html` as a Text import, so
  no `wrangler.jsonc` change was needed. `src/apps/dist/` is gitignored (via
  the existing bare `dist` pattern) and rebuilt by the `predev`/`predeploy`
  npm hooks; run `npm run build:apps` manually before `wrangler dev`/`deploy`
  if you're invoking Wrangler directly.
- **Wiring:** in `src/index.ts`, `APP_UI` maps each tool name to its
  `ui://` resource URI + built HTML. Those three tools are registered with
  `registerAppTool`/`registerAppResource` (from `@modelcontextprotocol/ext-apps/server`)
  instead of `this.server.tool`/`.registerResource`, with
  `_meta: { ui: { resourceUri } }` on the tool linking it to the resource.
  `getIssues` keeps its existing `defaultProjectId` injection logic — only
  the registration call changed, not the handler.
- **Two tsconfigs:** the UI code runs in a browser iframe and needs the DOM
  lib, which conflicts with the root `tsconfig.json` (Worker-only, no
  `"dom"` in `lib`). `src/apps/tsconfig.json` covers `src/apps/**` instead
  (excluded from the root config); `npm run typecheck` runs both. Ambient
  module declarations for the built `*.html` imports (used by `src/index.ts`)
  and `*.css` side-effect imports (used by the apps) live in `src/env.d.ts`
  and `src/apps/global.d.ts` respectively.
- **Testing UI code:** a `main.ts` entry point runs DOM/`App` bootstrap code
  at module load time (`document.getElementById`, `new App(...).connect()`),
  which throws immediately under Vitest's `node` environment. Keep pure
  logic (markdown-lite rendering, tool-result parsing, HTML string builders)
  in a sibling module with zero top-level side effects — see
  `daily-report/markdown.ts`, `issue-list/parse.ts`, `issue-detail/render.ts`
  — and import it from both `main.ts` and a `*.test.ts` file next to it.

### When adding a UI to another tool

1. Add a new `src/apps/<name>/` directory (`index.html` + `main.ts`,
   following an existing app's structure) and its name to the `APPS` array
   in `scripts/build-apps.mjs`.
2. Add an entry to `APP_UI` in `src/index.ts` (`resourceUri` under
   `ui://backlog/...`, `title`, `description`, the built-HTML import) and
   move the tool's registration from the generic `this.server.tool` loop to
   `registerAppTool`/`registerAppResource` (mirror the `getIssues` or
   `get_issue_with_comments` block).
3. Run `npm run build:apps && npm run typecheck && npm test` before
   committing — the build step is required for `wrangler dev`/`deploy` to
   find the imported `*.html`, but is *not* required for `tsc`/`vitest`
   (the ambient `declare module "*.html"` satisfies the type checker, and no
   test imports `src/index.ts` directly).
