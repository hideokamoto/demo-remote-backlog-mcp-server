import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/style.css";
import { extractError, extractJson, renderState } from "../shared/dom";
import type { LeanIssue } from "../shared/issue-view";
import { applyInitialHostTheme, watchHostTheme } from "../shared/theme";
import { extractIssueRows, type IssueRow } from "./parse";
import { LOADING_STATE_HTML, renderErrorState, renderIssueDetailCard, renderIssueTable } from "./render";

const root = document.getElementById("root")!;
let rows: IssueRow[] = [];
// Bumped on every row click so a slow response for a since-superseded click
// can't overwrite a later click's result (see showIssueDetail).
let detailRequestId = 0;

function renderTable(summary: string): void {
	root.innerHTML = renderIssueTable(summary, rows);
	root.querySelectorAll<HTMLButtonElement>("button.row-select").forEach((button) => {
		button.addEventListener("click", () => showIssueDetail(rows[Number(button.dataset.index)]));
	});
}

async function showIssueDetail(row: IssueRow): Promise<void> {
	const requestId = ++detailRequestId;
	const detail = document.getElementById("issue-detail");
	if (!detail) return;
	detail.innerHTML = LOADING_STATE_HTML;
	try {
		const result = await app.callServerTool({ name: "getIssue", arguments: { issueIdOrKey: row.key } });
		if (requestId !== detailRequestId) return; // a newer click already took over
		const error = extractError(result);
		if (error) {
			detail.innerHTML = renderErrorState(error);
			return;
		}
		const issue = extractJson<LeanIssue>(result);
		detail.innerHTML = issue ? renderIssueDetailCard(issue) : "";
	} catch (error) {
		if (requestId !== detailRequestId) return;
		detail.innerHTML = renderErrorState(error instanceof Error ? error.message : String(error));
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
