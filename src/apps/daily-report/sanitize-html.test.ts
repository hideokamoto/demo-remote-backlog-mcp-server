// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeReportHtml } from "./sanitize-html";

describe("sanitizeReportHtml", () => {
	it("keeps HtmlTemplate's own tags and allowed classes", () => {
		const input = `<div class="backlog-report"><h2>DEMO: Demo</h2><div class="comment">hi</div><hr></div>`;
		expect(sanitizeReportHtml(input)).toBe(input);
	});

	it("drops disallowed tags entirely, including their attributes and content", () => {
		expect(sanitizeReportHtml(`<img src=x onerror="alert(1)">`)).toBe("");
		expect(sanitizeReportHtml(`<script>alert(1)</script>`)).toBe("");
		expect(sanitizeReportHtml(`<iframe src="https://evil.example/track"></iframe>`)).toBe("");
	});

	it("drops attribute-boundary edge cases a regex tokenizer could miss (e.g. no space before an attribute)", () => {
		// <svg/onload=alert(1)> — the HTML parser treats the `/` as marking a
		// self-closing SVG start tag with an `onload` attribute, not part of
		// the tag name. A naive regex requiring whitespace before attributes
		// can fail to recognize this as a tag at all and pass it through raw.
		expect(sanitizeReportHtml(`<svg/onload=alert(1)>`)).toBe("");
		expect(sanitizeReportHtml(`<svg/onload=alert(1)><p>text</p>`)).toBe("<p>text</p>");
	});

	it("strips a class value that isn't in the allowlist", () => {
		expect(sanitizeReportHtml(`<div class="evil">x</div>`)).toBe("<div>x</div>");
	});

	it("strips non-class attributes (e.g. inline event handlers) from allowed tags", () => {
		expect(sanitizeReportHtml(`<div onclick="alert(1)">x</div>`)).toBe("<div>x</div>");
	});

	it("leaves already-escaped entities (real Backlog content) untouched", () => {
		const input = `<div class="comment">&lt;script&gt;alert(1)&lt;/script&gt;</div>`;
		expect(sanitizeReportHtml(input)).toBe(input);
	});
});
