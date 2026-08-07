// generate_daily_report's HtmlTemplate (src/daily-report-generator/generators.ts)
// already HTML-escapes every Backlog-sourced field before it emits `report`, so
// today there's no reachable path for user content to inject a raw tag here.
// This is a defense-in-depth backstop against that invariant silently breaking
// in the future (e.g. a new HtmlTemplate field that forgets to escape): rather
// than trust an opaque "starts with <" string as safe markup, only the exact
// tag/class vocabulary HtmlTemplate can produce survives — everything else
// (script/img/svg/event-handler attributes/etc.) is dropped.
const ALLOWED_TAGS = new Set(["p", "h2", "h3", "h4", "ul", "li", "hr", "div", "em", "br"]);
const ALLOWED_CLASSES = new Set(["comment", "meta", "backlog-report"]);

const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*)?)\s*\/?>/g;

export function sanitizeReportHtml(html: string): string {
	return html.replace(TAG_RE, (match, tagRaw: string, attrsRaw: string) => {
		const tag = tagRaw.toLowerCase();
		if (!ALLOWED_TAGS.has(tag)) return "";
		if (match.startsWith("</")) return `</${tag}>`;

		const classMatch = /\bclass\s*=\s*"([^"]*)"/.exec(attrsRaw);
		const cls = classMatch && ALLOWED_CLASSES.has(classMatch[1]) ? ` class="${classMatch[1]}"` : "";
		return `<${tag}${cls}>`;
	});
}
