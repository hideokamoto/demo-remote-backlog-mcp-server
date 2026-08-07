import { describe, expect, it } from "vitest";
import { renderIssueHeader } from "./issue-view";

describe("renderIssueHeader", () => {
	it("renders key, summary, and status/priority/type badges", () => {
		const html = renderIssueHeader({
			issueKey: "DEMO-1",
			summary: "Fix the thing",
			status: { name: "In Progress" },
			priority: { name: "High" },
			issueType: { name: "Bug" },
			assignee: { name: "Alice" },
		});
		expect(html).toContain("DEMO-1");
		expect(html).toContain("Fix the thing");
		expect(html).toContain("In Progress");
		expect(html).toContain("badge-accent"); // In Progress
		expect(html).toContain("badge-danger"); // High priority
		expect(html).toContain("Alice");
	});

	it("escapes untrusted fields", () => {
		const html = renderIssueHeader({ issueKey: "DEMO-2", summary: `<img src=x onerror=alert(1)>` });
		expect(html).not.toContain("<img src=x");
		expect(html).toContain("&lt;img");
	});

	it("omits optional sections when data is missing", () => {
		const html = renderIssueHeader({ issueKey: "DEMO-3", summary: "No extras" });
		expect(html).not.toContain("badge-accent");
		expect(html).not.toContain("prewrap"); // no description
	});
});
