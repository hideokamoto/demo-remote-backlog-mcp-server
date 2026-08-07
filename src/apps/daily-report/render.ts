import { escapeHtml, formatDate } from "../shared/dom";
import { renderMarkdownLite } from "./markdown";
import { sanitizeReportHtml } from "./sanitize-html";

export interface DailyReportData {
	date: string;
	groupedByProject: Record<string, unknown[]>;
	report: string;
}

/** Builds the report page's HTML. Pure — `main.ts` is the only place that assigns it to the DOM. */
export function renderDailyReport(data: DailyReportData): string {
	const projects = Object.entries(data.groupedByProject ?? {});
	const trimmed = data.report.trim();
	// generate_daily_report's `report` is server-rendered (markdown/text/html
	// chosen via templateType); when it's already HTML, sanitize it against the
	// exact tag/class vocabulary HtmlTemplate can produce before rendering it
	// (see sanitize-html.ts) rather than trusting the "starts with <" string outright.
	const isHtml = trimmed.startsWith("<");

	return `
		<div class="stack">
			<div class="row">
				<h2 style="margin:0;font-size:var(--font-heading-sm-size,16px)">Daily Report</h2>
				<span class="badge badge-accent">${escapeHtml(formatDate(data.date))}</span>
			</div>
			${
				projects.length
					? `<div class="row">${projects
							.map(([key, activities]) => `<span class="badge">${escapeHtml(key)} · ${activities.length}</span>`)
							.join("")}</div>`
					: '<div class="muted">No projects with activity on this date.</div>'
			}
			<div class="card report-body">
				${trimmed ? (isHtml ? sanitizeReportHtml(trimmed) : renderMarkdownLite(trimmed)) : '<div class="muted">No activity recorded.</div>'}
			</div>
		</div>
	`;
}
