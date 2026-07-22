import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type BacklogClient, type ToolDef, executeTool, projectFields, tools } from "./tools";

/**
 * Build a fake BacklogClient where every method is a vi.fn() returning the
 * given sentinel value. Lets us assert (a) which method a tool calls, (b) with
 * what arguments, and (c) that the tool serialises the return value verbatim.
 */
function fakeBacklog(returnValue: unknown = { ok: true }): BacklogClient {
	return new Proxy({} as Record<string | symbol, unknown>, {
		get: (target, prop) => {
			// Respect explicitly assigned mocks; otherwise auto-vivify a stub fn.
			if (!(prop in target)) {
				target[prop] = vi.fn().mockResolvedValue(returnValue);
			}
			return target[prop];
		},
	}) as unknown as BacklogClient;
}

function getTool(name: string): ToolDef {
	const tool = tools.find((t) => t.name === name);
	if (!tool) throw new Error(`tool not found: ${name}`);
	return tool;
}

/** Run a tool's handler and return the parsed JSON payload of its first content item. */
async function run(name: string, backlog: BacklogClient, args: Record<string, unknown> = {}) {
	const result = await getTool(name).handler(backlog, args);
	return result;
}

describe("tools registry", () => {
	it("registers all 23 tools", () => {
		expect(tools).toHaveLength(23);
	});

	it("has the expected tool names", () => {
		expect(tools.map((t) => t.name).sort()).toEqual(
			[
				"getMyself",
				"getUsers",
				"getProjects",
				"getProjectUsers",
				"getIssueTypes",
				"getProjectStatuses",
				"getPriorities",
				"getIssues",
				"getIssue",
				"postIssue",
				"patchIssue",
				"getIssueComments",
				"postIssueComments",
				"getNotifications",
				"get_user_activities",
				"get_issue_with_comments",
				"generate_daily_report",
				"summarize_daily_activities",
				"getDocuments",
				"getDocument",
				"getDocumentTree",
				"addDocument",
				"deleteDocument",
			].sort(),
		);
	});

	it("gives every tool a unique name, a description, and a schema", () => {
		const names = new Set<string>();
		for (const tool of tools) {
			expect(tool.name).toBeTruthy();
			expect(tool.description.length).toBeGreaterThan(0);
			expect(tool.schema).toBeTypeOf("object");
			expect(names.has(tool.name)).toBe(false);
			names.add(tool.name);
		}
	});

	it("serialises the Backlog response as JSON text content", async () => {
		const payload = { id: 1, name: "Alice" };
		const result = await run("getMyself", fakeBacklog(payload));
		expect(result).toEqual({
			content: [{ type: "text", text: JSON.stringify(payload) }],
		});
	});
});

describe("no-argument tools", () => {
	it.each(["getMyself", "getUsers", "getPriorities"])("%s calls the matching method", async (name) => {
		const backlog = fakeBacklog();
		const method = vi.fn().mockResolvedValue({ ok: true });
		(backlog as Record<string, unknown>)[name] = method;
		await run(name, backlog);
		expect(method).toHaveBeenCalledWith();
	});
});

describe("project lookup tools", () => {
	it("getProjects passes archived/all params through", async () => {
		const backlog = fakeBacklog();
		const getProjects = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getProjects = getProjects;
		await run("getProjects", backlog, { archived: true });
		expect(getProjects).toHaveBeenCalledWith({ archived: true });
	});

	it.each(["getProjectUsers", "getIssueTypes", "getProjectStatuses"])(
		"%s forwards projectIdOrKey as a positional argument",
		async (name) => {
			const backlog = fakeBacklog();
			const method = vi.fn().mockResolvedValue([]);
			(backlog as Record<string, unknown>)[name] = method;
			await run(name, backlog, { projectIdOrKey: "DEMO" });
			expect(method).toHaveBeenCalledWith("DEMO");
		},
	);
});

describe("issue tools", () => {
	it("getIssues forwards filter params as a single object", async () => {
		const backlog = fakeBacklog();
		const getIssues = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getIssues = getIssues;
		await run("getIssues", backlog, { projectId: [1], statusId: [2], keyword: "bug" });
		expect(getIssues).toHaveBeenCalledWith({ projectId: [1], statusId: [2], keyword: "bug" });
	});

	it("getIssue forwards issueIdOrKey positionally", async () => {
		const backlog = fakeBacklog();
		const getIssue = vi.fn().mockResolvedValue({});
		(backlog as Record<string, unknown>).getIssue = getIssue;
		await run("getIssue", backlog, { issueIdOrKey: "DEMO-1" });
		expect(getIssue).toHaveBeenCalledWith("DEMO-1");
	});

	it("postIssue forwards the params object", async () => {
		const backlog = fakeBacklog();
		const postIssue = vi.fn().mockResolvedValue({});
		(backlog as Record<string, unknown>).postIssue = postIssue;
		const params = { projectId: 1, summary: "Bug", issueTypeId: 2, priorityId: 3 };
		await run("postIssue", backlog, params);
		expect(postIssue).toHaveBeenCalledWith(params);
	});

	it("patchIssue splits issueIdOrKey from the update params", async () => {
		const backlog = fakeBacklog();
		const patchIssue = vi.fn().mockResolvedValue({});
		(backlog as Record<string, unknown>).patchIssue = patchIssue;
		await run("patchIssue", backlog, {
			issueIdOrKey: "DEMO-1",
			statusId: 3,
			comment: "done",
		});
		expect(patchIssue).toHaveBeenCalledWith("DEMO-1", { statusId: 3, comment: "done" });
	});
});

describe("comment tools", () => {
	it("getIssueComments splits issueIdOrKey from the query params", async () => {
		const backlog = fakeBacklog();
		const getIssueComments = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getIssueComments = getIssueComments;
		await run("getIssueComments", backlog, { issueIdOrKey: "DEMO-1", count: 5, order: "desc" });
		expect(getIssueComments).toHaveBeenCalledWith("DEMO-1", { count: 5, order: "desc" });
	});

	it("postIssueComments splits issueIdOrKey from the body params", async () => {
		const backlog = fakeBacklog();
		const postIssueComments = vi.fn().mockResolvedValue({});
		(backlog as Record<string, unknown>).postIssueComments = postIssueComments;
		await run("postIssueComments", backlog, { issueIdOrKey: "DEMO-1", content: "hello" });
		expect(postIssueComments).toHaveBeenCalledWith("DEMO-1", { content: "hello" });
	});
});

describe("notification tools", () => {
	it("getNotifications forwards the query params", async () => {
		const backlog = fakeBacklog();
		const getNotifications = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getNotifications = getNotifications;
		await run("getNotifications", backlog, { count: 10, order: "desc" });
		expect(getNotifications).toHaveBeenCalledWith({ count: 10, order: "desc" });
	});

	it("getNotifications defaults to an empty params object when none given", async () => {
		const backlog = fakeBacklog();
		const getNotifications = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getNotifications = getNotifications;
		await run("getNotifications", backlog);
		expect(getNotifications).toHaveBeenCalledWith({});
	});
});

describe("executeTool error handling", () => {
	it("returns a structured isError result when the Backlog call throws", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getMyself = vi.fn().mockRejectedValue(new Error("boom"));
		const result = await executeTool(getTool("getMyself"), backlog, {});
		expect(result.isError).toBe(true);
		expect(result.content[0]).toEqual({ type: "text", text: expect.stringContaining("boom") });
	});

	it("normalises non-Error throws to a string message", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getMyself = vi.fn().mockRejectedValue("nope");
		const result = await executeTool(getTool("getMyself"), backlog, {});
		expect(result.isError).toBe(true);
		expect(result.content[0]).toEqual({ type: "text", text: expect.stringContaining("nope") });
	});

	it("passes a successful result through unchanged", async () => {
		const result = await executeTool(getTool("getMyself"), fakeBacklog({ id: 1 }), {});
		expect(result.isError).toBeUndefined();
		expect(result.content[0]).toEqual({ type: "text", text: JSON.stringify({ id: 1 }) });
	});
});

describe("document tools", () => {
	it("getDocuments forwards filter params as a single object", async () => {
		const backlog = fakeBacklog();
		const getDocuments = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getDocuments = getDocuments;
		await run("getDocuments", backlog, { projectId: [745522], keyword: "議事録", offset: 0 });
		expect(getDocuments).toHaveBeenCalledWith({ projectId: [745522], keyword: "議事録", offset: 0 });
	});

	it("getDocuments passes offset-only call", async () => {
		const backlog = fakeBacklog();
		const getDocuments = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getDocuments = getDocuments;
		await run("getDocuments", backlog, { offset: 0 });
		expect(getDocuments).toHaveBeenCalledWith({ offset: 0 });
	});

	it("getDocument forwards documentId as a positional string argument", async () => {
		const backlog = fakeBacklog();
		const getDocument = vi.fn().mockResolvedValue({ id: "01234567-89ab-7def-0123-456789abcdef", title: "Test" });
		(backlog as Record<string, unknown>).getDocument = getDocument;
		await run("getDocument", backlog, { documentId: "01234567-89ab-7def-0123-456789abcdef" });
		expect(getDocument).toHaveBeenCalledWith("01234567-89ab-7def-0123-456789abcdef");
	});

	it("getDocumentTree forwards projectIdOrKey as a positional argument", async () => {
		const backlog = fakeBacklog();
		const getDocumentTree = vi.fn().mockResolvedValue({ projectId: "745522", activeTree: { id: "root", children: [] } });
		(backlog as Record<string, unknown>).getDocumentTree = getDocumentTree;
		await run("getDocumentTree", backlog, { projectIdOrKey: 745522 });
		expect(getDocumentTree).toHaveBeenCalledWith(745522);
	});

	it("getDocumentTree accepts a string project key", async () => {
		const backlog = fakeBacklog();
		const getDocumentTree = vi.fn().mockResolvedValue({ projectId: "123" });
		(backlog as Record<string, unknown>).getDocumentTree = getDocumentTree;
		await run("getDocumentTree", backlog, { projectIdOrKey: "JP_STRIPES_CONNECT_2026" });
		expect(getDocumentTree).toHaveBeenCalledWith("JP_STRIPES_CONNECT_2026");
	});

	it("getDocumentTree returns an error when projectIdOrKey is omitted", async () => {
		const result = await executeTool(getTool("getDocumentTree"), fakeBacklog(), {});
		expect(result.isError).toBe(true);
		expect(result.content[0]).toEqual({ type: "text", text: expect.stringContaining("projectIdOrKey is required") });
	});

	it("getDocuments accepts a single numeric projectId and normalises it to an array", () => {
		const schema = z.object(getTool("getDocuments").schema);
		const parsed = schema.parse({ projectId: 745522, offset: 0 });
		expect(parsed.projectId).toEqual([745522]);
	});

	it("addDocument calls backlog.addDocument with the given params", async () => {
		const backlog = fakeBacklog();
		const addDocument = vi.fn().mockResolvedValue({ id: "01234567-89ab-7def-0123-456789abcdef" });
		(backlog as Record<string, unknown>).addDocument = addDocument;
		await run("addDocument", backlog, { projectId: 1, title: "New Doc", content: "Hello" });
		expect(addDocument).toHaveBeenCalledWith({ projectId: 1, title: "New Doc", content: "Hello" });
	});

	it("addDocument schema requires projectId and title; other fields are optional", () => {
		const schema = z.object(getTool("addDocument").schema);
		const parsed = schema.parse({ projectId: 42, title: "My Doc" });
		expect(parsed.projectId).toBe(42);
		expect(parsed.title).toBe("My Doc");
		expect(parsed.content).toBeUndefined();
	});

	it("deleteDocument calls backlog.deleteDocument with the documentId", async () => {
		const backlog = fakeBacklog();
		const deleteDocument = vi.fn().mockResolvedValue({ id: "01234567-89ab-7def-0123-456789abcdef" });
		(backlog as Record<string, unknown>).deleteDocument = deleteDocument;
		await run("deleteDocument", backlog, { documentId: "01234567-89ab-7def-0123-456789abcdef" });
		expect(deleteDocument).toHaveBeenCalledWith("01234567-89ab-7def-0123-456789abcdef");
	});
});

describe("numeric id coercion", () => {
	it("getIssues coerces a single numeric id into an array", () => {
		const schema = z.object(getTool("getIssues").schema);
		const parsed = schema.parse({ projectId: 5, statusId: [1, 2] });
		expect(parsed.projectId).toEqual([5]);
		expect(parsed.statusId).toEqual([1, 2]);
	});

	it("postIssue coerces a single notifiedUserId into an array", () => {
		const schema = z.object(getTool("postIssue").schema);
		const parsed = schema.parse({
			projectId: 1,
			summary: "Bug",
			issueTypeId: 2,
			priorityId: 3,
			notifiedUserId: 7,
		});
		expect(parsed.notifiedUserId).toEqual([7]);
	});

	it("postIssueComments coerces a single notifiedUserId into an array", () => {
		const schema = z.object(getTool("postIssueComments").schema);
		const parsed = schema.parse({ issueIdOrKey: "DEMO-1", content: "hi", notifiedUserId: 7 });
		expect(parsed.notifiedUserId).toEqual([7]);
	});
});

describe("resource_link mapping", () => {
	it("getIssues returns a count text block and resource_link blocks per issue", async () => {
		const backlog = fakeBacklog();
		const getIssues = vi.fn().mockResolvedValue([
			{ id: 101, issueKey: "DEMO-1", summary: "Fix the login bug" },
			{ id: 102, issueKey: "DEMO-2", summary: "Add dark mode" },
		]);
		(backlog as Record<string, unknown>).getIssues = getIssues;
		const result = await run("getIssues", backlog, {});
		expect(result.content[0]).toEqual({ type: "text", text: "Found 2 issue(s)." });
		expect(result.content[1]).toEqual({
			type: "resource_link",
			uri: "backlog://issues/DEMO-1",
			name: "DEMO-1: Fix the login bug",
			mimeType: "application/json",
			description: "Issue ID: 101",
		});
		expect(result.content[2]).toEqual({
			type: "resource_link",
			uri: "backlog://issues/DEMO-2",
			name: "DEMO-2: Add dark mode",
			mimeType: "application/json",
			description: "Issue ID: 102",
		});
	});

	it("getProjects returns a count text block and resource_link blocks per project", async () => {
		const backlog = fakeBacklog();
		const getProjects = vi.fn().mockResolvedValue([
			{ id: 1, projectKey: "DEMO", name: "Demo Project" },
			{ id: 2, projectKey: "TEST", name: "Test Project" },
		]);
		(backlog as Record<string, unknown>).getProjects = getProjects;
		const result = await run("getProjects", backlog, {});
		expect(result.content[0]).toEqual({ type: "text", text: "Found 2 project(s)." });
		expect(result.content[1]).toEqual({
			type: "resource_link",
			uri: "backlog://projects/DEMO",
			name: "DEMO: Demo Project",
			mimeType: "application/json",
			description: "Project ID: 1",
		});
		expect(result.content[2]).toEqual({
			type: "resource_link",
			uri: "backlog://projects/TEST",
			name: "TEST: Test Project",
			mimeType: "application/json",
			description: "Project ID: 2",
		});
	});

	it("getDocuments returns a count text block and resource_link blocks per document", async () => {
		const backlog = fakeBacklog();
		const getDocuments = vi.fn().mockResolvedValue([
			{ id: "01234567-89ab-7def-0123-456789abcdef", title: "Meeting Notes" },
			{ id: "fedcba98-7654-7def-3210-fedcba987654", title: "Project Plan" },
		]);
		(backlog as Record<string, unknown>).getDocuments = getDocuments;
		const result = await run("getDocuments", backlog, { offset: 0 });
		expect(result.content[0]).toEqual({ type: "text", text: "Found 2 document(s)." });
		expect(result.content[1]).toEqual({
			type: "resource_link",
			uri: "backlog://documents/01234567-89ab-7def-0123-456789abcdef",
			name: "Meeting Notes",
			mimeType: "application/json",
			description: "Document ID: 01234567-89ab-7def-0123-456789abcdef",
		});
		expect(result.content[2]).toEqual({
			type: "resource_link",
			uri: "backlog://documents/fedcba98-7654-7def-3210-fedcba987654",
			name: "Project Plan",
			mimeType: "application/json",
			description: "Document ID: fedcba98-7654-7def-3210-fedcba987654",
		});
	});

	it("getIssues returns a single count block when there are no issues", async () => {
		const backlog = fakeBacklog();
		const getIssues = vi.fn().mockResolvedValue([]);
		(backlog as Record<string, unknown>).getIssues = getIssues;
		const result = await run("getIssues", backlog, {});
		expect(result.content).toHaveLength(1);
		expect(result.content[0]).toEqual({ type: "text", text: "Found 0 issue(s)." });
	});
});

describe("field projection (lean defaults)", () => {
	/** Parse the JSON payload of a tool result's first content block. */
	function payload(result: Awaited<ReturnType<typeof run>>): any {
		return JSON.parse((result.content[0] as { text: string }).text);
	}

	const fullIssue = {
		id: 101,
		projectId: 1,
		issueKey: "DEMO-1",
		keyId: 1,
		issueType: { id: 1, name: "Bug" },
		summary: "Fix login bug",
		description: "Steps to reproduce...",
		priority: { id: 3, name: "High" },
		status: { id: 1, name: "Open" },
		assignee: { id: 5, name: "Bob" },
		category: [],
		versions: [],
		milestone: [],
		createdUser: { id: 9, name: "Alice", mailAddress: "alice@example.com" },
		created: "2024-01-01T00:00:00Z",
		updatedUser: { id: 9, name: "Alice" },
		updated: "2024-01-02T00:00:00Z",
		customFields: [],
		attachments: [],
		sharedFiles: [],
		stars: [],
	};

	it("getIssue returns only the lean fields by default", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		const result = await run("getIssue", backlog, { issueIdOrKey: "DEMO-1" });
		const parsed = payload(result);
		expect(parsed).toMatchObject({ id: 101, issueKey: "DEMO-1", summary: "Fix login bug" });
		expect(parsed).not.toHaveProperty("createdUser");
		expect(parsed).not.toHaveProperty("updatedUser");
		expect(parsed).not.toHaveProperty("customFields");
		expect(parsed).not.toHaveProperty("category");
	});

	it("getIssue honours an explicit fields list", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		const result = await run("getIssue", backlog, { issueIdOrKey: "DEMO-1", fields: ["id", "summary"] });
		const parsed = payload(result);
		expect(parsed).toEqual({ id: 101, summary: "Fix login bug" });
	});

	it("getIssue returns every field verbatim when full is true", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		const result = await run("getIssue", backlog, { issueIdOrKey: "DEMO-1", full: true });
		expect(payload(result)).toEqual(fullIssue);
	});

	it("getUsers projects each element of the array to the lean user fields", async () => {
		const backlog = fakeBacklog();
		const fullUsers = [
			{ id: 1, userId: "alice", name: "Alice", roleType: 1, mailAddress: "alice@example.com", lang: "ja" },
			{ id: 2, userId: "bob", name: "Bob", roleType: 2, mailAddress: "bob@example.com", lang: "en" },
		];
		(backlog as Record<string, unknown>).getUsers = vi.fn().mockResolvedValue(fullUsers);
		const result = await run("getUsers", backlog, {});
		expect(payload(result)).toEqual([
			{ id: 1, userId: "alice", name: "Alice", roleType: 1 },
			{ id: 2, userId: "bob", name: "Bob", roleType: 2 },
		]);
	});

	it("getUsers returns every field verbatim when full is true", async () => {
		const backlog = fakeBacklog();
		const fullUsers = [{ id: 1, userId: "alice", name: "Alice", roleType: 1, mailAddress: "alice@example.com" }];
		(backlog as Record<string, unknown>).getUsers = vi.fn().mockResolvedValue(fullUsers);
		const result = await run("getUsers", backlog, { full: true });
		expect(payload(result)).toEqual(fullUsers);
	});

	it("getProjectUsers projects to the lean user fields by default", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getProjectUsers = vi
			.fn()
			.mockResolvedValue([{ id: 1, userId: "alice", name: "Alice", roleType: 1, lang: "ja" }]);
		const result = await run("getProjectUsers", backlog, { projectIdOrKey: "DEMO" });
		expect(payload(result)).toEqual([{ id: 1, userId: "alice", name: "Alice", roleType: 1 }]);
	});

	it("getIssueComments projects each comment to the lean comment fields", async () => {
		const backlog = fakeBacklog();
		const fullComments = [
			{
				id: 11,
				projectId: 1,
				issueId: 101,
				content: "Looks good",
				changeLog: [],
				createdUser: { id: 9, name: "Alice" },
				created: "2024-01-01T00:00:00Z",
				updated: "2024-01-01T00:00:00Z",
				stars: [],
				notifications: [],
			},
		];
		(backlog as Record<string, unknown>).getIssueComments = vi.fn().mockResolvedValue(fullComments);
		const result = await run("getIssueComments", backlog, { issueIdOrKey: "DEMO-1" });
		expect(payload(result)).toEqual([
			{ id: 11, content: "Looks good", createdUser: { id: 9, name: "Alice" }, created: "2024-01-01T00:00:00Z" },
		]);
	});

	it("getNotifications projects to the lean notification fields by default", async () => {
		const backlog = fakeBacklog();
		const fullNotifications = [
			{
				id: 1,
				alreadyRead: false,
				reason: 2,
				resourceAlreadyRead: false,
				project: { id: 1, name: "Demo" },
				issue: { id: 101, summary: "Bug" },
				sender: { id: 9, name: "Alice" },
				created: "2024-01-01T00:00:00Z",
			},
		];
		(backlog as Record<string, unknown>).getNotifications = vi.fn().mockResolvedValue(fullNotifications);
		const result = await run("getNotifications", backlog, {});
		expect(payload(result)).toEqual([
			{
				id: 1,
				alreadyRead: false,
				reason: 2,
				resourceAlreadyRead: false,
				sender: { id: 9, name: "Alice" },
				created: "2024-01-01T00:00:00Z",
			},
		]);
	});

	it("getNotifications includes a requested nested field via an explicit fields list", async () => {
		const backlog = fakeBacklog();
		const fullNotifications = [{ id: 1, reason: 2, issue: { id: 101, summary: "Bug" } }];
		(backlog as Record<string, unknown>).getNotifications = vi.fn().mockResolvedValue(fullNotifications);
		const result = await run("getNotifications", backlog, { fields: ["id", "issue"] });
		expect(payload(result)).toEqual([{ id: 1, issue: { id: 101, summary: "Bug" } }]);
	});

	it("getDocument projects to the lean document fields by default", async () => {
		const backlog = fakeBacklog();
		const fullDocument = {
			id: "01234567-89ab-7def-0123-456789abcdef",
			projectId: 1,
			title: "Meeting Notes",
			plain: "Agenda...",
			json: "{}",
			statusId: 1,
			emoji: null,
			attachments: [],
			tags: [],
			createdUser: { id: 9, name: "Alice" },
			created: "2024-01-01T00:00:00Z",
			updatedUser: { id: 9, name: "Alice" },
			updated: "2024-01-02T00:00:00Z",
		};
		(backlog as Record<string, unknown>).getDocument = vi.fn().mockResolvedValue(fullDocument);
		const result = await run("getDocument", backlog, {
			documentId: "01234567-89ab-7def-0123-456789abcdef",
		});
		expect(payload(result)).toEqual({
			id: "01234567-89ab-7def-0123-456789abcdef",
			projectId: 1,
			title: "Meeting Notes",
			plain: "Agenda...",
			updated: "2024-01-02T00:00:00Z",
		});
	});

	it("get_user_activities drops the redundant createdUser by default but keeps project", async () => {
		const backlog = fakeBacklog();
		const activity = {
			id: 1,
			project: { id: 1, name: "Demo" },
			type: 2,
			content: { id: 1, summary: "Did something" },
			notifications: [],
			createdUser: { id: 9, name: "Alice" },
			created: "2024-01-01T00:00:00Z",
		};
		(backlog as Record<string, unknown>).getUserActivities = vi.fn().mockResolvedValue([activity]);
		const result = await run("get_user_activities", backlog, { userId: 9 });
		expect(payload(result)).toEqual([
			{
				id: 1,
				project: { id: 1, name: "Demo" },
				type: 2,
				content: { id: 1, summary: "Did something" },
				created: "2024-01-01T00:00:00Z",
			},
		]);
	});

	it("get_issue_with_comments applies lean projection to both issue and comments by default", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		(backlog as Record<string, unknown>).getIssueComments = vi
			.fn()
			.mockResolvedValue([{ id: 11, content: "hi", createdUser: { id: 9 }, created: "x", changeLog: [] }]);
		const result = await run("get_issue_with_comments", backlog, { issueKey: "DEMO-1" });
		const parsed = payload(result);
		expect(parsed.issue).not.toHaveProperty("createdUser");
		expect(parsed.issue).toMatchObject({ id: 101, issueKey: "DEMO-1" });
		expect(parsed.comments[0]).not.toHaveProperty("changeLog");
		expect(parsed.comments[0]).toEqual({ id: 11, content: "hi", createdUser: { id: 9 }, created: "x" });
	});

	it("get_issue_with_comments returns everything verbatim when full is true", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		const comments = [{ id: 11, content: "hi", changeLog: [{ field: "status" }] }];
		(backlog as Record<string, unknown>).getIssueComments = vi.fn().mockResolvedValue(comments);
		const result = await run("get_issue_with_comments", backlog, { issueKey: "DEMO-1", full: true });
		expect(payload(result)).toEqual({ issue: fullIssue, comments });
	});

	it("get_issue_with_comments applies an explicit fields list to both the issue and each comment", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		(backlog as Record<string, unknown>).getIssueComments = vi
			.fn()
			.mockResolvedValue([{ id: 11, content: "hi", created: "x" }]);
		const result = await run("get_issue_with_comments", backlog, { issueKey: "DEMO-1", fields: ["id"] });
		expect(payload(result)).toEqual({ issue: { id: 101 }, comments: [{ id: 11 }] });
	});

	it("an explicit empty fields list is treated as full data, not the lean default", async () => {
		const backlog = fakeBacklog();
		(backlog as Record<string, unknown>).getIssue = vi.fn().mockResolvedValue(fullIssue);
		const result = await run("getIssue", backlog, { issueIdOrKey: "DEMO-1", fields: [] });
		expect(payload(result)).toEqual(fullIssue);
	});
});

describe("projectFields unsafe-field denylist (defense-in-depth)", () => {
	const obj = { id: 1, name: "Alice" };

	it("drops __proto__/constructor/prototype from a requested fields list", () => {
		expect(projectFields(obj, ["id", "__proto__", "constructor", "prototype"])).toEqual({ id: 1 });
	});

	it("returns an empty projected object when every requested field is unsafe", () => {
		expect(projectFields(obj, ["__proto__", "constructor"])).toEqual({});
	});

	it("does not pollute Object.prototype even when __proto__ is requested", () => {
		projectFields(obj, ["__proto__"]);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("applies the denylist per-element for arrays", () => {
		expect(projectFields([obj, { id: 2, name: "Bob" }], ["id", "__proto__"])).toEqual([{ id: 1 }, { id: 2 }]);
	});
});
