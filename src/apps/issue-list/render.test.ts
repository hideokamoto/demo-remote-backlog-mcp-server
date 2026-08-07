import { describe, expect, it } from "vitest";
import { renderErrorState, renderIssueDetailCard, renderIssueTable } from "./render";

describe("renderIssueTable", () => {
	it("renders a row per issue with an escaped key/summary", () => {
		const html = renderIssueTable("Found 1 issue(s).", [{ key: "DEMO-1", summary: "<b>Fix</b> it" }]);
		expect(html).toContain("DEMO-1");
		expect(html).toContain("&lt;b&gt;Fix&lt;/b&gt; it");
		expect(html).toContain('data-index="0"');
		expect(html).toContain('id="issue-detail"');
	});

	it("shows an empty state when there are no rows", () => {
		expect(renderIssueTable("Found 0 issue(s).", [])).toContain("No issues found.");
	});
});

describe("renderIssueDetailCard / renderErrorState", () => {
	it("wraps the issue header in a card", () => {
		expect(renderIssueDetailCard({ issueKey: "DEMO-2", summary: "Detail" })).toContain("DEMO-2");
	});

	it("escapes the error message", () => {
		expect(renderErrorState(`<script>x</script>`)).toContain("&lt;script&gt;");
	});
});
