import { escapeHtml } from "../shared/dom";

/** Minimal line-based markdown → HTML for headings, bullet lists, `**bold**`, and `` `code` ``. */
export function renderMarkdownLite(text: string): string {
	const inline = (line: string): string =>
		escapeHtml(line)
			.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
			.replace(/`([^`]+)`/g, "<code>$1</code>");

	const lines = text.split(/\r?\n/);
	const html: string[] = [];
	let inList = false;
	const closeList = () => {
		if (inList) {
			html.push("</ul>");
			inList = false;
		}
	};

	for (const line of lines) {
		const heading = /^(#{1,4})\s+(.*)$/.exec(line);
		const bullet = /^[-*]\s+(.*)$/.exec(line);
		if (heading) {
			closeList();
			const level = Math.min(heading[1].length + 1, 6);
			html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
		} else if (bullet) {
			if (!inList) {
				html.push("<ul>");
				inList = true;
			}
			html.push(`<li>${inline(bullet[1])}</li>`);
		} else if (line.trim() === "") {
			closeList();
		} else {
			closeList();
			html.push(`<p>${inline(line)}</p>`);
		}
	}
	closeList();
	return html.join("\n");
}
