import { describe, expect, it } from "vitest";
import { renderComment, renderIssuePage } from "./render";

describe("renderComment", () => {
	it("renders the author and content", () => {
		const html = renderComment({ id: 1, content: "LGTM", createdUser: { name: "Bob" }, created: "2026-08-07T00:00:00Z" });
		expect(html).toContain("Bob");
		expect(html).toContain("LGTM");
	});

	it("falls back to 'Unknown' when createdUser is missing", () => {
		expect(renderComment({ id: 2, content: "hi" })).toContain("Unknown");
	});

	it("escapes comment content", () => {
		const html = renderComment({ id: 3, content: `<img src=x onerror=alert(1)>` });
		expect(html).not.toContain("<img src=x");
		expect(html).toContain("&lt;img");
	});
});

describe("renderIssuePage", () => {
	it("renders the issue header, comment count, and each comment", () => {
		const html = renderIssuePage({
			issue: { issueKey: "DEMO-1", summary: "Fix it" },
			comments: [{ id: 1, content: "first", createdUser: { name: "Alice" } }],
		});
		expect(html).toContain("DEMO-1");
		expect(html).toContain("(1)");
		expect(html).toContain("Alice");
		expect(html).toContain('id="reply-text"');
		expect(html).toContain('id="reply-submit"');
	});

	it("shows an empty state when there are no comments", () => {
		expect(renderIssuePage({ issue: { issueKey: "DEMO-2" }, comments: [] })).toContain("No comments yet.");
	});
});
