import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/style.css";
import { escapeHtml, extractError, extractJson, formatDate, renderState } from "../shared/dom";
import { applyInitialHostTheme, watchHostTheme } from "../shared/theme";
import { renderMarkdownLite } from "./markdown";

interface DailyReportData {
	date: string;
	groupedByProject: Record<string, unknown[]>;
	report: string;
}

function render(data: DailyReportData): void {
	const root = document.getElementById("root")!;
	const projects = Object.entries(data.groupedByProject ?? {});
	const trimmed = data.report.trim();
	// generate_daily_report's `report` is server-rendered (markdown/text/html
	// chosen via templateType); when it's already HTML, render it directly.
	const isHtml = trimmed.startsWith("<");

	root.innerHTML = `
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
				${trimmed ? (isHtml ? trimmed : renderMarkdownLite(trimmed)) : '<div class="muted">No activity recorded.</div>'}
			</div>
		</div>
	`;
}

const app = new App({ name: "Backlog Daily Report", version: "1.0.0" });

watchHostTheme(app);

app.ontoolresult = (result) => {
	const root = document.getElementById("root")!;
	const error = extractError(result);
	if (error) {
		renderState(root, error, "error");
		return;
	}
	const data = extractJson<DailyReportData>(result);
	if (data) {
		render(data);
	} else {
		renderState(root, "No report data received.", "error");
	}
};

app
	.connect()
	.then(() => applyInitialHostTheme(app))
	.catch((error) => {
		renderState(document.getElementById("root")!, `Failed to connect: ${error instanceof Error ? error.message : String(error)}`, "error");
	});
