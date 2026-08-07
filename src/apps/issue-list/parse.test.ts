import { describe, expect, it } from "vitest";
import { extractIssueRows } from "./parse";

describe("extractIssueRows", () => {
	it("splits resource_link name into key/summary and keeps the summary text block", () => {
		const result = {
			content: [
				{ type: "text", text: "Found 2 issue(s)." },
				{ type: "resource_link", uri: "backlog://issues/DEMO-1", name: "DEMO-1: Fix login bug" },
				{ type: "resource_link", uri: "backlog://issues/DEMO-2", name: "DEMO-2: Add dark mode" },
			],
		};
		const { summary, issues } = extractIssueRows(result);
		expect(summary).toBe("Found 2 issue(s).");
		expect(issues).toEqual([
			{ key: "DEMO-1", summary: "Fix login bug" },
			{ key: "DEMO-2", summary: "Add dark mode" },
		]);
	});

	it("falls back to the uri-derived key when name has no ': ' separator", () => {
		const result = { content: [{ type: "resource_link", uri: "backlog://issues/DEMO-9", name: "DEMO-9" }] };
		expect(extractIssueRows(result).issues).toEqual([{ key: "DEMO-9", summary: "DEMO-9" }]);
	});

	it("generates a default summary and empty issue list for missing/empty content", () => {
		expect(extractIssueRows(undefined)).toEqual({ summary: "Found 0 issue(s).", issues: [] });
		expect(extractIssueRows({ content: [] })).toEqual({ summary: "Found 0 issue(s).", issues: [] });
	});
});
