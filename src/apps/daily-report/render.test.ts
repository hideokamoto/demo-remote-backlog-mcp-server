// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderDailyReport } from "./render";

describe("renderDailyReport", () => {
	it("shows the date and a badge per project with its activity count", () => {
		const html = renderDailyReport({
			date: "2026-08-07",
			groupedByProject: { DEMO: [{}, {}], OTHER: [{}] },
			report: "## Today\n- did stuff",
		});
		expect(html).toContain("DEMO · 2");
		expect(html).toContain("OTHER · 1");
		expect(html).toContain("<h3>Today</h3>");
	});

	it("renders an html-templated report directly instead of running it through markdown-lite", () => {
		const html = renderDailyReport({ date: "2026-08-07", groupedByProject: {}, report: "<p>already html</p>" });
		expect(html).toContain("<p>already html</p>");
	});

	it("shows empty states for no projects / no report body", () => {
		const html = renderDailyReport({ date: "2026-08-07", groupedByProject: {}, report: "   " });
		expect(html).toContain("No projects with activity on this date.");
		expect(html).toContain("No activity recorded.");
	});
});
