import { escapeHtml, formatDate } from "./dom";

/** The subset of a Backlog issue's `LEAN.issue` fields the shared header cares about. */
export interface LeanIssue {
	issueKey?: string;
	summary?: string;
	description?: string | null;
	issueType?: { name?: string } | null;
	status?: { name?: string } | null;
	priority?: { name?: string } | null;
	assignee?: { name?: string } | null;
	startDate?: string | null;
	dueDate?: string | null;
	estimatedHours?: number | null;
}

function statusBadgeClass(name: string | undefined): string {
	const n = (name ?? "").toLowerCase();
	if (/(closed|完了|resolved|処理済)/.test(n)) return "badge-success";
	if (/(progress|処理中)/.test(n)) return "badge-accent";
	if (/(open|未対応)/.test(n)) return "badge-warning";
	return "badge";
}

function priorityBadgeClass(name: string | undefined): string {
	const n = (name ?? "").toLowerCase();
	if (/(high|高)/.test(n)) return "badge-danger";
	if (/(low|低)/.test(n)) return "badge";
	return "badge-accent";
}

/** Renders an issue's key/type/status/priority/assignee/dates/description as an HTML string. */
export function renderIssueHeader(issue: LeanIssue): string {
	const { status, priority, issueType, assignee } = issue;
	const metaParts: string[] = [];
	if (assignee?.name) metaParts.push(`<span>\u{1F464} ${escapeHtml(assignee.name)}</span>`);
	if (issue.startDate || issue.dueDate) {
		metaParts.push(`<span>\u{1F4C5} ${formatDate(issue.startDate)} → ${formatDate(issue.dueDate)}</span>`);
	}
	if (issue.estimatedHours != null) metaParts.push(`<span>⏱ ${escapeHtml(issue.estimatedHours)}h est.</span>`);

	return `
		<div class="stack">
			<div class="row">
				<span class="muted" style="font-family:var(--font-mono)">${escapeHtml(issue.issueKey ?? "")}</span>
				${issueType?.name ? `<span class="badge">${escapeHtml(issueType.name)}</span>` : ""}
				${status?.name ? `<span class="badge ${statusBadgeClass(status.name)}">${escapeHtml(status.name)}</span>` : ""}
				${priority?.name ? `<span class="badge ${priorityBadgeClass(priority.name)}">${escapeHtml(priority.name)}</span>` : ""}
			</div>
			<h2 style="margin:0;font-size:var(--font-heading-sm-size,16px)">${escapeHtml(issue.summary ?? "(no summary)")}</h2>
			${metaParts.length ? `<div class="row muted">${metaParts.join("")}</div>` : ""}
			${issue.description ? `<pre class="prewrap">${escapeHtml(issue.description)}</pre>` : ""}
		</div>
	`;
}
