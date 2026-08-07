import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/style.css";
import { escapeHtml, extractError, extractJson, renderState } from "../shared/dom";
import { renderIssueHeader, type LeanIssue } from "../shared/issue-view";
import { applyInitialHostTheme, watchHostTheme } from "../shared/theme";
import { extractIssueRows, type IssueRow } from "./parse";

const root = document.getElementById("root")!;
let rows: IssueRow[] = [];

function renderTable(summary: string): void {
	root.innerHTML = `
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

	root.querySelectorAll<HTMLTableRowElement>("tr[data-index]").forEach((tr) => {
		tr.addEventListener("click", () => showIssueDetail(rows[Number(tr.dataset.index)]));
	});
}

async function showIssueDetail(row: IssueRow): Promise<void> {
	const detail = document.getElementById("issue-detail");
	if (!detail) return;
	detail.innerHTML = '<div class="state">Loading issue…</div>';
	try {
		const result = await app.callServerTool({ name: "getIssue", arguments: { issueIdOrKey: row.key } });
		const error = extractError(result);
		if (error) {
			detail.innerHTML = `<div class="state state-error">${escapeHtml(error)}</div>`;
			return;
		}
		const issue = extractJson<LeanIssue>(result);
		detail.innerHTML = issue ? `<div class="card">${renderIssueHeader(issue)}</div>` : "";
	} catch (error) {
		detail.innerHTML = `<div class="state state-error">${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
	}
}

const app = new App({ name: "Backlog Issue List", version: "1.0.0" });

watchHostTheme(app);

app.ontoolresult = (result) => {
	const error = extractError(result);
	if (error) {
		renderState(root, error, "error");
		return;
	}
	const { summary, issues } = extractIssueRows(result);
	rows = issues;
	renderTable(summary);
};

app
	.connect()
	.then(() => applyInitialHostTheme(app))
	.catch((error) => {
		renderState(root, `Failed to connect: ${error instanceof Error ? error.message : String(error)}`, "error");
	});
