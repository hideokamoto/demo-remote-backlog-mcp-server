const HTML_ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

export function escapeHtml(value: unknown): string {
	return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

export function formatDate(value: string | null | undefined): string {
	if (!value) return "-";
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) return escapeHtml(value);
	return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(value: string | null | undefined): string {
	if (!value) return "-";
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) return escapeHtml(value);
	return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Renders a loading/error/empty placeholder into `root`. */
export function renderState(root: HTMLElement, message: string, variant: "loading" | "error" | "empty" = "loading"): void {
	root.innerHTML = `<div class="state${variant === "error" ? " state-error" : ""}">${escapeHtml(message)}</div>`;
}

/**
 * Extracts and JSON-parses the first text content block from an MCP tool
 * result (works for both `app.callServerTool()`'s `CallToolResult` and
 * `app.ontoolresult`'s notification params, which share the same `content` shape).
 */
export function extractJson<T>(
	result: { content?: Array<{ type: string; text?: string; [key: string]: unknown }>; isError?: boolean } | undefined,
): T | undefined {
	if (!result || result.isError) return undefined;
	const block = result.content?.find((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string");
	if (!block) return undefined;
	try {
		return JSON.parse(block.text) as T;
	} catch {
		return undefined;
	}
}

/** The error message from a failed tool result, if any. */
export function extractError(
	result: { content?: Array<{ type: string; text?: string; [key: string]: unknown }>; isError?: boolean } | undefined,
): string | undefined {
	if (!result?.isError) return undefined;
	return result.content?.find((c) => c.type === "text")?.text ?? "Unknown error";
}
