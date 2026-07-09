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

Cached reads carry a 60-second TTL (`DEFAULT_ENTITY_CACHE_TTL_MS`) as a
backstop against edits made outside this session; within that window, a read
can return data that's already been changed elsewhere (e.g. edited directly
in the Backlog web UI a moment earlier). There is no per-call way to force a
live fetch — `full: true` only affects which fields are returned, not
whether the read is fresh.

The cache is backed by **Durable Object storage** (`this.ctx.storage`), not
the Cloudflare Cache API (`caches.default`). The `MyMCP` agent is a
per-session Durable Object, so DO storage naturally scopes cached data to one
authenticated user. The Cache API is shared per-colo across every session
that lands on that colo — using it here would risk serving one authenticated
user's Backlog data to a different user. Do not switch this to the Cache API
without keying every entry by userId.

Issue lookups are cached under both the numeric `id` and the `issueKey`
alias (Backlog issues are addressable by either); writes refresh/invalidate
both.

### When adding a tool that reads/writes a cached entity

1. If it reads an entity type already cached (issue, document, users,
   project users), route it through `backlog.<method>` as usual — the
   `getBacklogClient()`-provided client already caches transparently.
2. If it writes an entity type already cached, add write-through or
   invalidation logic to the relevant `case` in `wrapBacklogWithCache`
   (`src/caching-backlog-client.ts`) so stale data isn't served afterwards.
3. If a new tool should get a lean default, add its field set to `LEAN` in
   `src/tools.ts` and add `fields`/`full` to its schema, shaping its handler's
   result with `shapeResult`.
