import { describe, expect, it } from "vitest";
import { renderMarkdownLite } from "./markdown";

describe("renderMarkdownLite", () => {
	it("converts headings, bullets, bold, and code spans", () => {
		const html = renderMarkdownLite("## Today\n- Fixed **DEMO-1**\n- Reviewed `PR #2`");
		expect(html).toContain("<h3>Today</h3>");
		expect(html).toContain("<ul>");
		expect(html).toContain("<li>Fixed <strong>DEMO-1</strong></li>");
		expect(html).toContain("<code>PR #2</code>");
		expect(html).toContain("</ul>");
	});

	it("closes an open list before a heading or paragraph", () => {
		const html = renderMarkdownLite("- one\n- two\n## Next");
		expect(html.indexOf("</ul>")).toBeLessThan(html.indexOf("<h3>Next</h3>"));
	});

	it("escapes HTML in the source text", () => {
		expect(renderMarkdownLite("<script>alert(1)</script>")).toContain("&lt;script&gt;");
	});

	it("wraps plain lines in paragraphs and skips blank lines", () => {
		const html = renderMarkdownLite("line one\n\nline two");
		expect(html).toBe("<p>line one</p>\n<p>line two</p>");
	});
});
