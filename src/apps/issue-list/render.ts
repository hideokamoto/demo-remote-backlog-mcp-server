import { escapeHtml } from "../shared/dom";
import { renderIssueHeader, type LeanIssue } from "../shared/issue-view";
import type { IssueRow } from "./parse";

/** The clickable issue table plus an empty `#issue-detail` slot for the selected row's card. */
export function renderIssueTable(summary: string, rows: IssueRow[]): string {
	return `
		<div class="stack">
			<div class="muted">${escapeHtml(summary)}</div>
			${
				rows.length
					? `<table>
							<thead><tr><th>Key</th><th>Summary</th></tr></thead>
							<tbody>
								${rows
									.map(
										(row, i) => `
									<tr class="clickable" data-index="${i}">
										<td style="font-family:var(--font-mono)">${escapeHtml(row.key)}</td>
										<td>${escapeHtml(row.summary)}</td>
									</tr>`,
									)
									.join("")}
							</tbody>
						</table>`
					: '<div class="muted">No issues found.</div>'
			}
			<div id="issue-detail"></div>
		</div>
	`;
}

export function renderIssueDetailCard(issue: LeanIssue): string {
	return `<div class="card">${renderIssueHeader(issue)}</div>`;
}

export function renderErrorState(message: string): string {
	return `<div class="state state-error">${escapeHtml(message)}</div>`;
}

export const LOADING_STATE_HTML = '<div class="state">Loading issue…</div>';
