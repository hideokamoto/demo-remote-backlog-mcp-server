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

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a date. Backlog's date fields (issue startDate/dueDate, report
 * date) are date-only strings ("YYYY-MM-DD"), which `new Date()` parses as
 * UTC midnight — rendering with the local timezone would show the previous
 * day west of UTC. Force `timeZone: "UTC"` for exactly that shape so the
 * calendar date shown always matches the input, regardless of the viewer's
 * timezone.
 */
export function formatDate(value: string | null | undefined): string {
	if (!value) return "-";
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) return escapeHtml(value);
	const timeZone = DATE_ONLY_RE.test(value) ? "UTC" : undefined;
	return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone });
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
