import { describe, expect, it } from "vitest";
import { renderComment } from "./render";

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
