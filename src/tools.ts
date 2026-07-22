import type { Backlog } from "backlog-js";
import pick from "just-pick";
import { z } from "zod";
import {
	generateDailyReport,
	getIssueWithComments,
	getUserActivities,
	summarizeDailyActivities,
} from "./backlog-tools.js";

/**
 * The subset of the `backlog-js` client used by the Phase 1 tools. Declaring it
 * as a `Pick` of the real `Backlog` class guarantees the registry stays in sync
 * with the SDK while letting tests pass in a lightweight mock.
 */
export type BacklogClient = Pick<
	Backlog,
	| "getMyself"
	| "getUsers"
	| "getProjects"
	| "getProjectUsers"
	| "getIssueTypes"
	| "getProjectStatuses"
	| "getPriorities"
	| "getIssues"
	| "getIssue"
	| "postIssue"
	| "patchIssue"
	| "getIssueComments"
	| "postIssueComments"
	| "getNotifications"
	| "getUserActivities"
	| "getDocuments"
	| "getDocument"
	| "getDocumentTree"
	| "addDocument"
	| "deleteDocument"
>;

/** A single `resource_link` content block as defined by the MCP spec. */
export interface ResourceLinkBlock {
	type: "resource_link";
	uri: string;
	name: string;
	mimeType?: string;
	description?: string;
}

/**
 * The MCP tool result shape. Content blocks may be plain text or resource_link
 * references. The index signature keeps it assignable to the SDK's
 * `CallToolResult`, which carries optional `_meta`/`isError` fields.
 */
export interface ToolResult {
	content: Array<{ type: "text"; text: string } | ResourceLinkBlock>;
	[key: string]: unknown;
}

/**
 * MCP tool annotations. These are hints that let clients (e.g. Claude's
 * permission UI) categorise tools into read-only vs write/delete groups.
 * Mirrors the SDK's `ToolAnnotations` shape.
 */
export interface ToolAnnotations {
	title?: string;
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

export interface ToolDef {
	name: string;
	description: string;
	schema: z.ZodRawShape;
	annotations: ToolAnnotations;
	handler: (backlog: BacklogClient, args: any) => Promise<ToolResult>;
}

/**
 * Define a tool with full type inference between its zod schema and handler args,
 * while storing it in the registry under the erased {@link ToolDef} type.
 */
function defineTool<S extends z.ZodRawShape>(def: {
	name: string;
	description: string;
	schema: S;
	annotations: ToolAnnotations;
	handler: (backlog: BacklogClient, args: z.infer<z.ZodObject<S>>) => Promise<ToolResult>;
}): ToolDef {
	return def as unknown as ToolDef;
}

/** Serialise any Backlog API response as the single JSON text block MCP clients expect. */
function jsonResult(data: unknown): ToolResult {
	return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

// Field names a `fields` request may never select, as defense-in-depth
// against prototype pollution. Verified directly that `just-pick`'s `key in
// obj` + plain assignment is currently a no-op for these against a plain
// JSON.parse'd Backlog entity (no own `__proto__`/`constructor` key), so this
// isn't fixing a live exploit — it removes the safety argument's dependence
// on that implementation detail (of `just-pick`, and of every Backlog
// response always being a plain-object JSON.parse result) continuing to hold.
const UNSAFE_FIELD_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Projects `data` (a single object or an array of objects) down to the given
 * top-level field names, using `just-pick`. `just-pick` only selects
 * top-level keys — it does not understand dot paths into nested objects —
 * but that's exactly where the token weight in Backlog entities lives (e.g.
 * an issue's `createdUser`, `assignee`, `category`, `customFields`), so
 * dropping whole top-level keys is already the high-value case.
 *
 * `fields` undefined or empty means "no projection" — the data is returned
 * as-is (used for the `full:true` escape hatch). Any name in
 * `UNSAFE_FIELD_NAMES` is dropped from the requested list before projecting
 * (a request for only unsafe names ends up with an empty projected object,
 * same as requesting any other field the source object doesn't have).
 */
export function projectFields(data: unknown, fields?: readonly string[]): unknown {
	if (!fields || fields.length === 0) return data;
	const keys: string[] = fields.filter((f) => !UNSAFE_FIELD_NAMES.has(f));
	const one = (x: unknown) =>
		x && typeof x === "object" && !Array.isArray(x) ? pick(x as Record<string, unknown>, keys) : x;
	return Array.isArray(data) ? data.map(one) : one(data);
}

/**
 * Resolves which field list to project through, given the priority
 * `full` > explicit `fields` > the tool's curated `leanFields` default.
 * An explicitly empty `fields: []` is distinct from an omitted `fields`: it
 * is passed straight to `projectFields`, which treats an empty list as "no
 * projection" per its own documented contract, so it resolves to the full
 * object rather than silently falling back to the lean default.
 */
function resolveFields(
	opts: { fields?: string[]; full?: boolean },
	leanFields: readonly string[],
): readonly string[] | undefined {
	return opts.full ? undefined : opts.fields !== undefined ? opts.fields : leanFields;
}

/**
 * Serialises `data` the same way `jsonResult` does, but shapes it first via
 * `resolveFields`. This is what makes the default response lean without the
 * calling agent having to ask for it, while `full`/`fields` still gives full
 * control.
 */
function shapeResult(
	data: unknown,
	opts: { fields?: string[]; full?: boolean },
	leanFields: readonly string[],
): ToolResult {
	return jsonResult(projectFields(data, resolveFields(opts, leanFields)));
}

/**
 * Build a ToolResult whose content is a summary text block followed by one
 * `resource_link` block per item. Used by list tools to avoid dumping large
 * JSON arrays into the LLM context.
 */
function resourceLinksResult(
	summary: string,
	links: ResourceLinkBlock[],
): ToolResult {
	return {
		content: [
			{ type: "text", text: summary },
			...links,
		],
	};
}

/**
 * Run a tool's handler, converting any thrown error (e.g. a failed Backlog API
 * request) into a structured `isError` result so the MCP client / LLM can read
 * and react to it instead of receiving an opaque server error.
 */
export async function executeTool(tool: ToolDef, backlog: BacklogClient, args: unknown): Promise<ToolResult> {
	try {
		return await tool.handler(backlog, args);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			content: [{ type: "text", text: `Backlog API error in ${tool.name}: ${message}` }],
			isError: true,
		};
	}
}

// Backlog requires `string | number` for *IdOrKey arguments: users pass keys
// like "DEMO-1" or numeric IDs.
const idOrKey = z.union([z.string(), z.number()]);
const order = z.enum(["asc", "desc"]);

// Shared `fields`/`full` schema fragments for tools whose response is shaped
// via `shapeResult`. Priority: full > fields > the tool's lean default.
const fields = z
	.array(z.string())
	.optional()
	.describe(
		'Optional list of top-level field names to include instead of the default lean set (e.g. ["id","issueKey","summary","status"]).',
	);
const full = z
	.boolean()
	.optional()
	.describe("Set true to return every field instead of the default lean subset.");

/**
 * Curated "lean" top-level field sets returned by default (i.e. when neither
 * `fields` nor `full` is given) for the heaviest tools. Chosen to keep what a
 * calling agent typically needs next (identity, state, body) while dropping
 * the bulky/repetitive nested objects (full user profiles, category/version
 * arrays, change logs) that `just-pick`'s top-level-only selection can drop
 * wholesale. Field names match the `backlog-js` `Entity.*` response shapes.
 */
const LEAN = {
	issue: [
		"id",
		"issueKey",
		"issueType",
		"summary",
		"description",
		"status",
		"priority",
		"assignee",
		"startDate",
		"dueDate",
		"estimatedHours",
		"actualHours",
		"updated",
	],
	// createdUser/updatedUser (full profiles), category/versions/milestone,
	// customFields, attachments, sharedFiles, stars are dropped by default.
	user: ["id", "userId", "name", "roleType"],
	// lang, mailAddress, lastLoginTime are dropped by default.
	comment: ["id", "content", "createdUser", "created"],
	// changeLog, stars, notifications, updated are dropped by default.
	notification: ["id", "alreadyRead", "reason", "resourceAlreadyRead", "sender", "created"],
	// project/issue/comment/pullRequest (each a full nested entity) are
	// dropped by default; pass fields:["issue"] (or full:true) to include them.
	document: ["id", "projectId", "title", "plain", "updated"],
	// json, statusId, emoji, attachments, tags, createdUser/updatedUser are dropped by default.
	activity: ["id", "project", "type", "content", "created"],
	// createdUser is dropped by default: get_user_activities is scoped to a
	// single resolved userId, so createdUser is identical on every element —
	// pure redundancy across the array. notifications is also dropped (almost
	// always empty for a user's own activity).
} as const;

/**
 * Builds the "Returns a lean subset of fields (...)" tool-description suffix
 * directly from a `LEAN` entry, so a description can't drift out of sync with
 * the field list it's describing (as opposed to hand-copying the list into
 * prose, which has no way to catch a future edit to one but not the other).
 */
const leanNote = (leanFields: readonly string[]) =>
	`Returns a lean subset of fields (${leanFields.join(", ")}) by default; pass fields or full:true for more.`;
// LLMs often pass a single number where Backlog expects a number[] (e.g. statusId).
// Accept either and always normalise to an array.
const numberOrArray = z
	.union([z.number(), z.array(z.number())])
	.transform((val) => (Array.isArray(val) ? val : [val]));
// Mirrors backlog-js `Option.Issue.SortKey`.
const issueSortKey = z.enum([
	"issueType",
	"category",
	"version",
	"milestone",
	"summary",
	"status",
	"priority",
	"attachment",
	"sharedFile",
	"created",
	"createdUser",
	"updated",
	"updatedUser",
	"assignee",
	"startDate",
	"dueDate",
	"estimatedHours",
	"actualHours",
	"childIssue",
]);

export const tools: ToolDef[] = [
	// ── User / space ──────────────────────────────────────────────────────────
	defineTool({
		name: "getMyself",
		description: "Get the authenticated user's own information from Backlog.",
		schema: {},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog) => jsonResult(await backlog.getMyself()),
	}),
	defineTool({
		name: "getUsers",
		description:
			"List all users in the Backlog space. Use this to resolve a person's name to the numeric userId required by assignee and notification parameters. " +
			leanNote(LEAN.user),
		schema: { fields, full },
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { fields, full }) => shapeResult(await backlog.getUsers(), { fields, full }, LEAN.user),
	}),

	// ── Project metadata (ID resolution) ────────────────────────────────────────
	defineTool({
		name: "getProjects",
		description: "List the projects the authenticated user can access, to resolve project IDs and keys.",
		schema: {
			archived: z.boolean().optional().describe("Filter by archived state; omit to include both."),
			all: z.boolean().optional().describe("Admins only: include every project in the space."),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => {
			const projects = await backlog.getProjects(args);
			const links: ResourceLinkBlock[] = projects.map((p: { projectKey: string; name: string; id: number }) => ({
				type: "resource_link" as const,
				uri: `backlog://projects/${p.projectKey}`,
				name: `${p.projectKey}: ${p.name}`,
				mimeType: "application/json",
				description: `Project ID: ${p.id}`,
			}));
			return resourceLinksResult(`Found ${links.length} project(s).`, links);
		},
	}),
	defineTool({
		name: "getProjectUsers",
		description:
			"List the members of a project. Use this to resolve a name to the assigneeId needed when creating or filtering issues. " +
			leanNote(LEAN.user),
		schema: {
			projectIdOrKey: idOrKey.describe('Project ID or key, e.g. "DEMO".'),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { projectIdOrKey, fields, full }) =>
			shapeResult(await backlog.getProjectUsers(projectIdOrKey), { fields, full }, LEAN.user),
	}),
	defineTool({
		name: "getIssueTypes",
		description:
			"List the issue types (e.g. Bug, Task) of a project. Required to resolve the issueTypeId when creating an issue.",
		schema: {
			projectIdOrKey: idOrKey.describe('Project ID or key, e.g. "DEMO".'),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { projectIdOrKey }) => jsonResult(await backlog.getIssueTypes(projectIdOrKey)),
	}),
	defineTool({
		name: "getProjectStatuses",
		description:
			"List the statuses (e.g. Open, In Progress, Closed) of a project. Use this to resolve the statusId for filtering or for changing an issue's status.",
		schema: {
			projectIdOrKey: idOrKey.describe('Project ID or key, e.g. "DEMO".'),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { projectIdOrKey }) => jsonResult(await backlog.getProjectStatuses(projectIdOrKey)),
	}),
	defineTool({
		name: "getPriorities",
		description: "List the space-wide issue priorities (High, Normal, Low) to resolve the priorityId.",
		schema: {},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog) => jsonResult(await backlog.getPriorities()),
	}),

	// ── Issues ──────────────────────────────────────────────────────────────────
	defineTool({
		name: "getIssues",
		description:
			"Search and list issues with filters such as project, status, assignee, keyword, and date ranges.",
		schema: {
			projectId: numberOrArray.optional().describe("Filter by project IDs."),
			issueTypeId: numberOrArray.optional().describe("Filter by issue type IDs."),
			categoryId: numberOrArray.optional().describe("Filter by category IDs."),
			milestoneId: numberOrArray.optional().describe("Filter by milestone (version) IDs."),
			statusId: numberOrArray.optional().describe("Filter by status IDs."),
			priorityId: numberOrArray.optional().describe("Filter by priority IDs."),
			assigneeId: numberOrArray.optional().describe("Filter by assignee user IDs."),
			parentIssueId: numberOrArray.optional().describe("Filter to children of these parent issue IDs."),
			keyword: z.string().optional().describe("Full-text search keyword."),
			createdSince: z.string().optional().describe("Created on or after this date (yyyy-MM-dd)."),
			createdUntil: z.string().optional().describe("Created on or before this date (yyyy-MM-dd)."),
			updatedSince: z.string().optional().describe("Updated on or after this date (yyyy-MM-dd)."),
			updatedUntil: z.string().optional().describe("Updated on or before this date (yyyy-MM-dd)."),
			dueDateSince: z.string().optional().describe("Due on or after this date (yyyy-MM-dd)."),
			dueDateUntil: z.string().optional().describe("Due on or before this date (yyyy-MM-dd)."),
			sort: issueSortKey.optional().describe("Sort key, e.g. created, updated, dueDate, priority."),
			order: order.optional().describe("Sort order."),
			offset: z.number().optional().describe("Pagination offset."),
			count: z.number().optional().describe("Number of issues to return (1-100, default 20)."),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => {
			const issues = await backlog.getIssues(args);
			const links: ResourceLinkBlock[] = issues.map((issue: { issueKey: string; summary: string; id: number }) => ({
				type: "resource_link" as const,
				uri: `backlog://issues/${issue.issueKey}`,
				name: `${issue.issueKey}: ${issue.summary}`,
				mimeType: "application/json",
				description: `Issue ID: ${issue.id}`,
			}));
			return resourceLinksResult(`Found ${links.length} issue(s).`, links);
		},
	}),
	defineTool({
		name: "getIssue",
		description:
			"Get the details of a single issue by its key or numeric ID. " +
			leanNote(LEAN.issue) +
			" Additional fields available via fields/full include createdUser, updatedUser, category, milestone, customFields, attachments, resolution, and parentIssueId.",
		schema: {
			issueIdOrKey: idOrKey.describe('Issue key (e.g. "DEMO-123") or numeric ID.'),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { issueIdOrKey, fields, full }) =>
			shapeResult(await backlog.getIssue(issueIdOrKey), { fields, full }, LEAN.issue),
	}),
	defineTool({
		name: "postIssue",
		description:
			"Create a new issue. projectId, summary, issueTypeId and priorityId are required (resolve them with getProjects, getIssueTypes and getPriorities first).",
		schema: {
			projectId: z.number().describe("Project ID."),
			summary: z.string().describe("Issue summary / title."),
			issueTypeId: z.number().describe("Issue type ID (from getIssueTypes)."),
			priorityId: z.number().describe("Priority ID (from getPriorities)."),
			description: z.string().optional().describe("Issue body."),
			assigneeId: z.number().optional().describe("Assignee user ID."),
			parentIssueId: z.number().optional().describe("Parent issue ID, to create a child issue."),
			startDate: z.string().optional().describe("Start date (yyyy-MM-dd)."),
			dueDate: z.string().optional().describe("Due date (yyyy-MM-dd)."),
			estimatedHours: z.number().optional().describe("Estimated hours."),
			categoryId: numberOrArray.optional().describe("Category IDs."),
			milestoneId: numberOrArray.optional().describe("Milestone (version) IDs."),
			versionId: numberOrArray.optional().describe("Affected version IDs."),
			notifiedUserId: numberOrArray.optional().describe("User IDs to notify."),
		},
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => jsonResult(await backlog.postIssue(args)),
	}),
	defineTool({
		name: "patchIssue",
		description:
			"Update an issue: change its status, assignee, due date, or add a comment. Set statusId to move an issue (e.g. to In Progress or Closed); use comment to record progress at the same time.",
		schema: {
			issueIdOrKey: idOrKey.describe('Issue key (e.g. "DEMO-123") or numeric ID.'),
			summary: z.string().optional().describe("New summary / title."),
			description: z.string().optional().describe("New body."),
			statusId: z.number().optional().describe("New status ID (from getProjectStatuses)."),
			resolutionId: z.number().optional().describe("Resolution ID, set when closing."),
			assigneeId: z.number().optional().describe("New assignee user ID."),
			priorityId: z.number().optional().describe("New priority ID."),
			startDate: z.string().optional().describe("Start date (yyyy-MM-dd)."),
			dueDate: z.string().optional().describe("Due date (yyyy-MM-dd)."),
			estimatedHours: z.number().optional().describe("Estimated hours."),
			actualHours: z.number().optional().describe("Actual hours."),
			comment: z.string().optional().describe("Comment to add alongside the update."),
			notifiedUserId: numberOrArray.optional().describe("User IDs to notify."),
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
		handler: async (backlog, { issueIdOrKey, ...params }) =>
			jsonResult(await backlog.patchIssue(issueIdOrKey, params)),
	}),

	// ── Comments ──────────────────────────────────────────────────────────────
	defineTool({
		name: "getIssueComments",
		description:
			"List the comments on an issue, with optional pagination and ordering. " +
			leanNote(LEAN.comment) +
			" Additional fields available via fields/full include changeLog and stars.",
		schema: {
			issueIdOrKey: idOrKey.describe('Issue key (e.g. "DEMO-123") or numeric ID.'),
			minId: z.number().optional().describe("Return comments with an ID greater than this."),
			maxId: z.number().optional().describe("Return comments with an ID less than this."),
			count: z.number().optional().describe("Number of comments to return (1-100, default 20)."),
			order: order.optional().describe("Sort order."),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { issueIdOrKey, fields, full, ...params }) =>
			shapeResult(await backlog.getIssueComments(issueIdOrKey, params), { fields, full }, LEAN.comment),
	}),
	defineTool({
		name: "postIssueComments",
		description: "Add a comment to an issue, optionally notifying users.",
		schema: {
			issueIdOrKey: idOrKey.describe('Issue key (e.g. "DEMO-123") or numeric ID.'),
			content: z.string().describe("Comment body (Markdown / Backlog notation supported)."),
			notifiedUserId: numberOrArray.optional().describe("User IDs to notify."),
		},
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { issueIdOrKey, ...params }) =>
			jsonResult(await backlog.postIssueComments(issueIdOrKey, params)),
	}),

	// ── Notifications ───────────────────────────────────────────────────────────
	defineTool({
		name: "getNotifications",
		description:
			"List notifications addressed to the authenticated user (mentions, assignments, comments). " +
			leanNote(LEAN.notification) +
			' The default omits what triggered the notification and its related project; pass fields:["issue"], fields:["comment"], fields:["project"], fields:["pullRequest"], or fields:["pullRequestComment"] to include the relevant one.',
		schema: {
			minId: z.number().optional().describe("Return notifications with an ID greater than this."),
			maxId: z.number().optional().describe("Return notifications with an ID less than this."),
			count: z.number().optional().describe("Number to return (1-100)."),
			order: order.optional().describe("Sort order."),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { fields, full, ...args }) =>
			shapeResult(await backlog.getNotifications(args), { fields, full }, LEAN.notification),
	}),

	// ── Documents ──────────────────────────────────────────────────────────────
	defineTool({
		name: "getDocuments",
		description:
			"List Backlog documents with optional filters. Each result includes a 'plain' field with the full document body, so title listing and body reference can be done in a single API call. Omit projectId to use the defaultProjectId preference.",
		schema: {
			projectId: numberOrArray
				.optional()
				.describe("Filter by project IDs. A single number is also accepted and normalised to an array. Omit to use the defaultProjectId preference."),
			keyword: z.string().optional().describe("Filter documents by title keyword."),
			sort: z.enum(["created", "updated"]).optional().describe('Sort field: "created" or "updated".'),
			order: order.optional().describe('Sort order: "asc" or "desc" (default desc).'),
			offset: z.number().describe("Pagination offset (required by the Backlog API, use 0 to start from the beginning)."),
			count: z.number().optional().describe("Number of documents to return (1-100, default 20)."),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => {
			const documents = await backlog.getDocuments(args);
			const links: ResourceLinkBlock[] = documents.map((doc: { id: string; title: string }) => ({
				type: "resource_link" as const,
				uri: `backlog://documents/${doc.id}`,
				name: doc.title,
				mimeType: "application/json",
				description: `Document ID: ${doc.id}`,
			}));
			return resourceLinksResult(`Found ${links.length} document(s).`, links);
		},
	}),
	defineTool({
		name: "getDocument",
		description:
			"Get a single Backlog document by its ID (UUIDv7 string), including its 'plain' body text. " + leanNote(LEAN.document),
		schema: {
			documentId: z.string().describe("Document ID in UUIDv7 format (e.g. '01234567-89ab-7def-0123-456789abcdef')."),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { documentId, fields, full }) =>
			shapeResult(await backlog.getDocument(documentId), { fields, full }, LEAN.document),
	}),
	defineTool({
		name: "getDocumentTree",
		description:
			"Get the document folder/tree structure for a project, showing the parent-child hierarchy. Omit projectIdOrKey to use the defaultProjectId preference.",
		schema: {
			projectIdOrKey: idOrKey
				.optional()
				.describe('Project ID or key (e.g. "DEMO"). Omit to use the defaultProjectId preference.'),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { projectIdOrKey }) => {
			if (!projectIdOrKey) {
				throw new Error(
					"projectIdOrKey is required. Provide it directly or set the defaultProjectId preference via set_preference.",
				);
			}
			return jsonResult(await backlog.getDocumentTree(projectIdOrKey));
		},
	}),

	defineTool({
		name: "addDocument",
		description:
			"Create a new document in a Backlog project. Returns the created document including its ID.",
		schema: {
			projectId: z.number().describe("Project ID."),
			title: z.string().describe("Document title."),
			content: z.string().optional().describe("Document body (Backlog notation supported)."),
			emoji: z.string().optional().describe("Emoji icon for the document."),
			parentId: z
				.string()
				.optional()
				.describe("Parent document ID (UUIDv7) to create a child document."),
			addLast: z
				.boolean()
				.optional()
				.describe("Place this document last among siblings (default true)."),
		},
		annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => jsonResult(await backlog.addDocument(args)),
	}),
	defineTool({
		name: "deleteDocument",
		description: "Delete a Backlog document by its ID. Returns the deleted document.",
		schema: {
			documentId: z
				.string()
				.describe("Document ID in UUIDv7 format (e.g. '01234567-89ab-7def-0123-456789abcdef')."),
		},
		annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
		handler: async (backlog, { documentId }) => jsonResult(await backlog.deleteDocument(documentId)),
	}),

	// ── Activities & daily reports ──────────────────────────────────────────────
	defineTool({
		name: "get_user_activities",
		description:
			"Get a Backlog user's recent activities (work log). Use a userId < 1 for the authenticated user. " +
			leanNote(LEAN.activity) +
			" (createdUser is dropped since every activity here belongs to the same user.)",
		schema: {
			userId: z.number().describe("Backlog user ID. Use a value < 1 for the authenticated user."),
			activityTypeId: z.array(z.number()).optional().describe("Filter by activity type IDs."),
			minId: z.number().optional().describe("Return activities with an ID greater than this."),
			maxId: z.number().optional().describe("Return activities with an ID less than this."),
			count: z.number().optional().describe("Number of activities to return (1-100)."),
			order: order.optional().describe("Sort order."),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { fields, full, ...args }) =>
			shapeResult(await getUserActivities(backlog, args), { fields, full }, LEAN.activity),
	}),
	defineTool({
		name: "get_issue_with_comments",
		description:
			"Get an issue together with its comments in a single call. Provide either issueId or issueKey (e.g. DEMO-123). Convenient to avoid a second round-trip; for issues with very many comments, prefer getIssue + getIssueComments with pagination so the combined payload doesn't overflow the context window. " +
			"Returns a lean subset of fields for both the issue and each comment by default (dropping, among others, the issue's resolution/parentIssueId/customFields and each comment's changeLog/stars); pass fields (applied to both the issue and each comment) or full:true for everything.",
		schema: {
			issueId: z.string().optional().describe("Issue numeric ID (as a string)."),
			issueKey: z.string().optional().describe('Issue key, e.g. "DEMO-123".'),
			count: z.number().optional().describe("Number of comments to retrieve (default 100)."),
			order: order.optional().describe("Comment sort order (default asc)."),
			fields,
			full,
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, { fields, full, ...args }) => {
			const { issue, comments } = await getIssueWithComments(backlog, args);
			return jsonResult({
				issue: projectFields(issue, resolveFields({ fields, full }, LEAN.issue)),
				comments: projectFields(comments, resolveFields({ fields, full }, LEAN.comment)),
			});
		},
	}),
	defineTool({
		name: "generate_daily_report",
		description:
			"Generate a daily activity report for a Backlog user on a given date. Activities are filtered to meaningful ones (comments or substantive changes), grouped by project, and rendered. Use userId < 1 for the authenticated user.",
		schema: {
			userId: z.number().describe("Backlog user ID. Use a value < 1 for the authenticated user."),
			date: z.string().describe("Target date in YYYY-MM-DD format."),
			templateType: z
				.enum(["markdown", "text", "html"])
				.optional()
				.describe("Report output format (default markdown)."),
			language: z.enum(["ja", "en"]).optional().describe("Report language (default ja)."),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => jsonResult(await generateDailyReport(backlog, args)),
	}),
	defineTool({
		name: "summarize_daily_activities",
		description:
			"Get a Backlog user's meaningful activities for a given date as structured data (filtered and grouped by project), without a pre-rendered report, so the calling model can summarize them. Use userId < 1 for the authenticated user.",
		schema: {
			userId: z.number().describe("Backlog user ID. Use a value < 1 for the authenticated user."),
			date: z.string().describe("Target date in YYYY-MM-DD format."),
		},
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		handler: async (backlog, args) => jsonResult(await summarizeDailyActivities(backlog, args)),
	}),
];
