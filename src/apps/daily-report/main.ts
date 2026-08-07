import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/style.css";
import { extractError, extractJson, renderState } from "../shared/dom";
import { applyInitialHostTheme, watchHostTheme } from "../shared/theme";
import { renderDailyReport, type DailyReportData } from "./render";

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
		root.innerHTML = renderDailyReport(data);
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
