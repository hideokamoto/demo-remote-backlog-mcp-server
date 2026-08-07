import { afterEach, describe, expect, it, vi } from "vitest";
import { escapeHtml, extractError, extractJson, formatDate, formatDateTime } from "./dom";

describe("escapeHtml", () => {
	it("escapes HTML-significant characters", () => {
		expect(escapeHtml(`<script>alert("x")</script>`)).toBe("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
	});

	it("stringifies non-string values and treats null/undefined as empty", () => {
		expect(escapeHtml(42)).toBe("42");
		expect(escapeHtml(null)).toBe("");
		expect(escapeHtml(undefined)).toBe("");
	});
});

describe("formatDate / formatDateTime", () => {
	it("returns '-' for missing values", () => {
		expect(formatDate(null)).toBe("-");
		expect(formatDate(undefined)).toBe("-");
		expect(formatDateTime(null)).toBe("-");
	});

	it("falls back to the escaped raw string for unparseable dates", () => {
		expect(formatDate("not-a-date")).toBe("not-a-date");
	});

	it("formats a valid ISO date", () => {
		expect(formatDate("2026-08-07")).toContain("2026");
	});

	it("renders a date-only value on its own calendar day west of UTC (regression)", () => {
		vi.stubEnv("TZ", "America/Los_Angeles"); // UTC-7/8 — local midnight would roll back a day.
		expect(formatDate("2026-08-07")).toContain("Aug 7");
		expect(formatDate("2026-08-07")).not.toContain("Aug 6");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});
});

describe("extractJson", () => {
	it("parses the first text content block", () => {
		const result = { content: [{ type: "text", text: JSON.stringify({ a: 1 }) }] };
		expect(extractJson<{ a: number }>(result)).toEqual({ a: 1 });
	});

	it("returns undefined when the result is an error, missing, or unparseable", () => {
		expect(extractJson(undefined)).toBeUndefined();
		expect(extractJson({ isError: true, content: [{ type: "text", text: "{}" }] })).toBeUndefined();
		expect(extractJson({ content: [{ type: "text", text: "not json" }] })).toBeUndefined();
		expect(extractJson({ content: [{ type: "resource_link", uri: "x", name: "y" }] })).toBeUndefined();
	});
});

describe("extractError", () => {
	it("returns the text block when isError is set", () => {
		const result = { isError: true, content: [{ type: "text", text: "boom" }] };
		expect(extractError(result)).toBe("boom");
	});

	it("returns undefined for a successful result", () => {
		expect(extractError({ content: [{ type: "text", text: "ok" }] })).toBeUndefined();
		expect(extractError(undefined)).toBeUndefined();
	});
});
