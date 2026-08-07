// generate_daily_report's HtmlTemplate (src/daily-report-generator/generators.ts)
// already HTML-escapes every Backlog-sourced field before it emits `report`, so
// today there's no reachable path for user content to inject a raw tag here.
// This is a defense-in-depth backstop against that invariant silently breaking
// in the future (e.g. a new HtmlTemplate field that forgets to escape): rather
// than trust an opaque "starts with <" string as safe markup, only the exact
// tag/class vocabulary HtmlTemplate can produce survives — everything else
// (script/img/svg/event-handler attributes/etc.) is dropped.
//
// This uses the real HTML parser rather than a hand-rolled regex: HTML's
// tokenization rules have enough edge cases (e.g. `<svg/onload=alert(1)>` — a
// tag/attribute boundary with no whitespace before it) that a regex
// approximation is the wrong tool here. It parses via a detached
// `<template>` element's `.content` (a `DocumentFragment`) rather than
// `DOMParser().parseFromString()`: per the HTML spec, `<template>` content is
// never part of a document's active browsing context, so — unlike a
// DOMParser-produced `Document`, which is inert for scripts but can still
// issue `<img>`/`<iframe>` resource fetches while parsing — nothing in it
// fetches, before disallowed elements are even removed.
const ALLOWED_TAGS = new Set(["P", "H2", "H3", "H4", "UL", "LI", "HR", "DIV", "EM", "BR"]);
const ALLOWED_CLASSES = new Set(["comment", "meta", "backlog-report"]);

function sanitizeElement(parent: Node): void {
	for (const child of Array.from(parent.childNodes)) {
		if (child.nodeType !== Node.ELEMENT_NODE) continue;
		const childEl = child as Element;
		if (!ALLOWED_TAGS.has(childEl.tagName)) {
			parent.removeChild(childEl);
			continue;
		}
		const cls = childEl.getAttribute("class");
		for (const attr of Array.from(childEl.attributes)) {
			childEl.removeAttribute(attr.name);
		}
		if (cls && ALLOWED_CLASSES.has(cls)) {
			childEl.setAttribute("class", cls);
		}
		sanitizeElement(childEl);
	}
}

export function sanitizeReportHtml(html: string): string {
	const template = document.createElement("template");
	template.innerHTML = html;
	sanitizeElement(template.content);
	return template.innerHTML;
}
