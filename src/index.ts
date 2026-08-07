import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { Backlog } from "backlog-js";
import { z } from "zod";
import { BacklogHandler } from "./backlog-handler";
import { wrapBacklogWithCache } from "./caching-backlog-client";
import type { EntityCache } from "./entity-cache";
import { handleOAuthError } from "./oauth-error-response";
import { createIssueResourceTemplate, createProjectResourceTemplate } from "./resources";
import { executeTool, tools } from "./tools";
import { clearUserPref, getUserPrefs, setUserPref } from "./user-prefs";
import { UserStateDO } from "./user-state-do";
import { ALLOWED_PREF_KEYS, type PrefKey, type Props } from "./utils";

// The Durable Object class must be exported from the Worker entry module so
// the runtime can find it (see `durable_objects` in wrangler.jsonc).
export { UserStateDO };

/**
 * Returns the verified OAuth props of the current request, or throws when the
 * request is unauthenticated. `getMcpAuthContext()` reads the props that
 * `@cloudflare/workers-oauth-provider` decrypted from the MCP access token and
 * placed on the execution context — they are re-verified on every request, so
 * (unlike the previous `McpAgent` design) a stale identity can never be served
 * from a warm instance.
 */
function requireProps(): Props {
	const props = getMcpAuthContext()?.props as Props | undefined;
	if (!props?.userId) {
		throw new Error("User session is not authenticated or userId is missing");
	}
	return props;
}

/** Entity-cache view over the per-user Durable Object's RPC surface. */
function entityCacheOverRpc(stub: DurableObjectStub<UserStateDO>, scope: string): EntityCache {
	return {
		get: <T>(key: string) => stub.entityGet(scope, key) as Promise<T | undefined>,
		set: (key, data, fetchedAt) => stub.entitySet(scope, key, data, fetchedAt),
		delete: (key) => stub.entityDelete(scope, key),
	};
}

/**
 * Builds a Backlog client for the current request's authenticated user,
 * wrapped with the entity cache that lives in that user's Durable Object
 * (`UserStateDO`, addressed by the verified userId — never by a
 * client-supplied session id). The DO also owns token refresh, so concurrent
 * stateless requests share one single-flight refresh instead of racing.
 */
async function getBacklogClient(env: Env): Promise<Backlog> {
	const props = requireProps();
	const scope = `user:${props.userId}`;
	const stub = env.USER_STATE.get(env.USER_STATE.idFromName(scope));
	const accessToken = await stub.getValidAccessToken({
		accessToken: props.accessToken,
		expiresAt: props.expiresAt,
		refreshToken: props.refreshToken,
	});
	const raw = new Backlog({ accessToken, host: env.BACKLOG_HOST });
	return wrapBacklogWithCache(raw, entityCacheOverRpc(stub, scope));
}

/**
 * MCP SDK v2 server factory. `createMcpHandler` calls this once per request,
 * so registration happens on a fresh instance every time — all per-user state
 * lives in `UserStateDO` / KV, not on the server object.
 */
function createServer(env: Env): McpServer {
	const server = new McpServer({
		name: "Backlog OAuth Proxy Demo",
		version: "1.0.0",
	});

	const getBacklog = (): Promise<Backlog> => getBacklogClient(env);

	// Tools that need defaultProjectId injection are registered separately below.
	const PROJECT_INJECT_TOOLS = new Set(["getIssues", "getDocuments", "getDocumentTree"]);

	// Register all tools except those that need default project injection.
	for (const tool of tools) {
		if (PROJECT_INJECT_TOOLS.has(tool.name)) continue;
		server.registerTool(
			tool.name,
			{
				description: tool.description,
				inputSchema: z.object(tool.schema),
				annotations: tool.annotations,
			},
			async (args: unknown) => {
				const backlog = await getBacklog();
				return executeTool(tool, backlog, args);
			},
		);
	}

	// Helper to load the default project ID from preferences (returns undefined on failure).
	const getDefaultProjectId = async (): Promise<number | undefined> => {
		try {
			const prefs = await getUserPrefs(env.OAUTH_KV, requireProps().userId);
			return prefs.defaultProjectId;
		} catch {
			return undefined;
		}
	};

	// getIssues: inject defaultProjectId from user preferences when projectId is omitted.
	const getIssuesTool = tools.find((t) => t.name === "getIssues")!;
	server.registerTool(
		getIssuesTool.name,
		{
			description: getIssuesTool.description,
			inputSchema: z.object(getIssuesTool.schema),
			annotations: getIssuesTool.annotations,
		},
		async (args: Record<string, unknown>) => {
			const resolvedArgs = { ...args };
			if (!resolvedArgs.projectId) {
				const defaultProjectId = await getDefaultProjectId();
				if (defaultProjectId) {
					resolvedArgs.projectId = [defaultProjectId];
				}
			}
			const backlog = await getBacklog();
			return executeTool(getIssuesTool, backlog, resolvedArgs);
		},
	);

	// getDocuments: inject defaultProjectId when projectId array is omitted.
	const getDocumentsTool = tools.find((t) => t.name === "getDocuments")!;
	server.registerTool(
		getDocumentsTool.name,
		{
			description: getDocumentsTool.description,
			inputSchema: z.object(getDocumentsTool.schema),
			annotations: getDocumentsTool.annotations,
		},
		async (args: Record<string, unknown>) => {
			const resolvedArgs = { ...args };
			if (!resolvedArgs.projectId) {
				const defaultProjectId = await getDefaultProjectId();
				if (defaultProjectId) {
					resolvedArgs.projectId = [defaultProjectId];
				}
			}
			const backlog = await getBacklog();
			return executeTool(getDocumentsTool, backlog, resolvedArgs);
		},
	);

	// getDocumentTree: inject defaultProjectId when projectIdOrKey is omitted.
	const getDocumentTreeTool = tools.find((t) => t.name === "getDocumentTree")!;
	server.registerTool(
		getDocumentTreeTool.name,
		{
			description: getDocumentTreeTool.description,
			inputSchema: z.object(getDocumentTreeTool.schema),
			annotations: getDocumentTreeTool.annotations,
		},
		async (args: Record<string, unknown>) => {
			const resolvedArgs = { ...args };
			if (!resolvedArgs.projectIdOrKey) {
				const defaultProjectId = await getDefaultProjectId();
				if (defaultProjectId) {
					resolvedArgs.projectIdOrKey = defaultProjectId;
				}
			}
			const backlog = await getBacklog();
			return executeTool(getDocumentTreeTool, backlog, resolvedArgs);
		},
	);

	// Preference tools — registered inline because they need KV access via env.OAUTH_KV.
	server.registerTool(
		"get_preferences",
		{
			description:
				"Get the current user's saved preferences (e.g. defaultProjectId). Preferences persist across sessions.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		async () => {
			try {
				const prefs = await getUserPrefs(env.OAUTH_KV, requireProps().userId);
				return { content: [{ type: "text" as const, text: JSON.stringify(prefs) }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
			}
		},
	);

	server.registerTool(
		"set_preference",
		{
			description:
				"Save a preference that persists across sessions. Use defaultProjectId (numeric project ID) to avoid specifying a project on every getIssues call.",
			inputSchema: z.object({
				key: z.enum(ALLOWED_PREF_KEYS).describe("Preference key to set."),
				value: z.string().describe("Value to store. For defaultProjectId provide the numeric project ID as a string."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ key, value }: { key: PrefKey; value: string }) => {
			try {
				let coercedValue: number | string = value;
				if (key === "defaultProjectId") {
					const parsed = Number(value);
					if (isNaN(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
						return {
							content: [{ type: "text" as const, text: "Error: defaultProjectId must be a positive integer." }],
							isError: true,
						};
					}
					coercedValue = parsed;
				}
				await setUserPref(env.OAUTH_KV, requireProps().userId, key, coercedValue);
				return { content: [{ type: "text" as const, text: `Preference "${key}" saved.` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text" as const, text: `Error setting preference: ${message}` }],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"clear_preference",
		{
			description: "Remove a saved preference for the current user.",
			inputSchema: z.object({
				key: z.enum(ALLOWED_PREF_KEYS).describe("Preference key to clear."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ key }: { key: PrefKey }) => {
			try {
				await clearUserPref(env.OAUTH_KV, requireProps().userId, key);
				return { content: [{ type: "text" as const, text: `Preference "${key}" cleared.` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					content: [{ type: "text" as const, text: `Error clearing preference: ${message}` }],
					isError: true,
				};
			}
		},
	);

	// ── MCP Resources ──────────────────────────────────────────────────────────
	// Static resource: list all projects accessible to the authenticated user.
	server.registerResource(
		"backlog-projects",
		"backlog://projects",
		{
			title: "Backlog Projects",
			description: "All Backlog projects accessible to the authenticated user, returned as a JSON array.",
			mimeType: "application/json",
		},
		async (uri) => {
			try {
				const backlog = await getBacklog();
				const projects = await backlog.getProjects({});
				return {
					contents: [
						{
							uri: uri.href,
							mimeType: "application/json",
							text: JSON.stringify(projects),
						},
					],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Failed to fetch Backlog projects: ${message}`);
			}
		},
	);

	// ── Resource templates with argument completions ──────────────────────────
	// `backlog://projects/{projectKey}` — autocompletes projectKey against the
	// live list of projects the authenticated user can access.
	server.registerResource(
		"backlog-project",
		createProjectResourceTemplate(getBacklog),
		{ description: "Fetch a Backlog project by its project key." },
		async (uri, variables) => {
			const projectKey = String(variables.projectKey ?? "");
			try {
				const backlog = await getBacklog();
				const project = await backlog.getProject(projectKey);
				return {
					contents: [{ uri: uri.href, text: JSON.stringify(project), mimeType: "application/json" }],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					contents: [{ uri: uri.href, text: `Error fetching project "${projectKey}": ${message}` }],
				};
			}
		},
	);

	// `backlog://issues/{issueKey}` — autocompletes issueKey against the 20
	// most-recently-updated issues the authenticated user can see.
	server.registerResource(
		"backlog-issue",
		createIssueResourceTemplate(getBacklog),
		{ description: "Fetch a Backlog issue by its issue key (e.g. DEMO-123)." },
		async (uri, variables) => {
			const issueKey = String(variables.issueKey ?? "");
			try {
				const backlog = await getBacklog();
				const issue = await backlog.getIssue(issueKey);
				return {
					contents: [{ uri: uri.href, text: JSON.stringify(issue), mimeType: "application/json" }],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					contents: [{ uri: uri.href, text: `Error fetching issue "${issueKey}": ${message}` }],
				};
			}
		},
	);

	// Template resource: fetch a single document by its UUIDv7 ID.
	const documentTemplate = new ResourceTemplate("backlog://documents/{documentId}", { list: undefined });
	server.registerResource(
		"backlog-document",
		documentTemplate,
		{
			title: "Backlog Document",
			description: "A single Backlog document (wiki page) fetched by its UUIDv7 ID.",
			mimeType: "application/json",
		},
		async (uri, { documentId }) => {
			if (!documentId || typeof documentId !== "string") {
				throw new Error("Missing or invalid documentId parameter");
			}
			try {
				const backlog = await getBacklog();
				const document = await backlog.getDocument(documentId);
				return {
					contents: [
						{
							uri: uri.href,
							mimeType: "application/json",
							text: JSON.stringify(document),
						},
					],
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Failed to fetch Backlog document "${documentId}": ${message}`);
			}
		},
	);

	// ── Prompts ───────────────────────────────────────────────────────────────

	/**
	 * daily-report prompt — instructs the model to build a formatted daily
	 * activity report from Backlog data for a given date.
	 */
	server.registerPrompt(
		"daily-report",
		{
			title: "Daily Activity Report",
			description:
				"Generate a daily activity report from Backlog for a given date. " +
				"Uses the generate_daily_report tool to fetch activities and renders them in a readable format.",
			argsSchema: z.object({
				date: z
					.string()
					.optional()
					.describe("Target date in YYYY-MM-DD format. Defaults to today when omitted."),
				language: z
					.enum(["ja", "en"])
					.optional()
					.describe("Report language — 'ja' (Japanese) or 'en' (English). Defaults to ja."),
			}),
		},
		({ date, language }) => {
			const targetDate = date ?? new Date().toISOString().slice(0, 10);
			const lang = language ?? "ja";
			const text =
				`Please generate a daily activity report for ${targetDate} using the Backlog MCP server.\n\n` +
				`Steps:\n` +
				`1. Call the \`getMyself\` tool to obtain the authenticated user's numeric userId.\n` +
				`2. Call the \`generate_daily_report\` tool with userId, date="${targetDate}", language="${lang}", and templateType="markdown".\n` +
				`3. Present the resulting report clearly. If no activities are found, state that there were no recorded activities for the day.\n\n` +
				`Target date: ${targetDate}\n` +
				`Language: ${lang}`;
			return {
				messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
			};
		},
	);

	/**
	 * summarize-activities prompt — instructs the model to fetch and summarize
	 * a Backlog user's recent activities since a given date.
	 */
	server.registerPrompt(
		"summarize-activities",
		{
			title: "Summarize User Activities",
			description:
				"Summarize a Backlog user's recent activities. " +
				"Fetches structured activity data and asks the model to produce a concise summary.",
			argsSchema: z.object({
				userId: z
					.string()
					.optional()
					.describe("Backlog user ID as a string. Omit or pass '0' to use the authenticated user."),
				since: z
					.string()
					.optional()
					.describe("Start date for the summary window in YYYY-MM-DD format. Defaults to yesterday."),
			}),
		},
		({ userId, since }) => {
			const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
			const sinceDate = since ?? yesterday;
			const userIdNote =
				userId && userId !== "0"
					? `for user with ID ${userId}`
					: "for the authenticated user (pass userId < 1 to the tool)";
			const text =
				`Please summarize the Backlog activities ${userIdNote} since ${sinceDate}.\n\n` +
				`Steps:\n` +
				`1. If no userId was provided, call \`getMyself\` to obtain the authenticated user's numeric userId.\n` +
				`2. Call \`summarize_daily_activities\` with the resolved userId and date="${sinceDate}" to retrieve structured activity data.\n` +
				`3. Produce a concise, readable summary grouped by project. Highlight key accomplishments, comments added, and issues updated.\n` +
				`4. If there are no activities, clearly indicate that.\n\n` +
				`Since: ${sinceDate}`;
			return {
				messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
			};
		},
	);

	/**
	 * issue-triage prompt — instructs the model to triage open issues in a
	 * Backlog project and suggest priorities or next steps.
	 */
	server.registerPrompt(
		"issue-triage",
		{
			title: "Issue Triage",
			description:
				"Triage open issues in a Backlog project. " +
				"Fetches the current open issues and asks the model to suggest priorities and next steps.",
			argsSchema: z.object({
				projectKey: z
					.string()
					.describe("Backlog project key (e.g. 'DEMO'). Used to scope the issue list to a single project."),
			}),
		},
		({ projectKey }) => {
			const text =
				`Please triage the open issues in Backlog project "${projectKey}".\n\n` +
				`Steps:\n` +
				`1. Call \`getProjects\` to resolve the numeric projectId for key "${projectKey}".\n` +
				`2. Call \`getIssues\` with that projectId, filtering to open/unresolved statuses (use \`getProjectStatuses\` to find the open status IDs), and sort by priority descending.\n` +
				`3. For each issue, evaluate urgency based on due date, priority, and description.\n` +
				`4. Produce a triage report with:\n` +
				`   - **Critical / High** issues that need immediate attention\n` +
				`   - **Medium** issues that should be scheduled soon\n` +
				`   - **Low / Backlog** items that can be deferred\n` +
				`5. For each critical/high issue, suggest a recommended next step or assignee.\n\n` +
				`Project key: ${projectKey}`;
			return {
				messages: [{ role: "user" as const, content: { type: "text" as const, text } }],
			};
		},
	);

	return server;
}

// Built once per Worker isolate rather than per request: `createMcpHandler`
// allocates its own event bus, listen router, and in-flight request tracking
// internally, none of which should be thrown away and rebuilt on every MCP
// call. The `McpServerFactory` it wraps only receives `{ era, authInfo,
// requestInfo }` — no `env` — so `env` is threaded through via a module-level
// binding updated on each request instead. This is safe because a given
// Worker isolate's bindings/secrets never vary across requests; only the
// factory (invoked internally, once per request, to register fresh tools)
// needs a live reference at call time.
let latestEnv: Env;
const mcpHandler = createMcpHandler(() => createServer(latestEnv), { route: "/mcp" });

export default new OAuthProvider({
	apiHandler: {
		// The stateless MCP handler resolves the request's auth context from
		// `ctx.props` (set by OAuthProvider after verifying the bearer token) and
		// exposes it to tool/resource callbacks via `getMcpAuthContext()`.
		fetch: (request: Request, env: Env, ctx: ExecutionContext) => {
			latestEnv = env;
			return mcpHandler(request, env, ctx);
		},
	},
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: BacklogHandler as any,
	tokenEndpoint: "/token",
	onError: handleOAuthError,
});
