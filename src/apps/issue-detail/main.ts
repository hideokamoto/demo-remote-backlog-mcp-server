import { App } from "@modelcontextprotocol/ext-apps";
import "../shared/style.css";
import { extractError, extractJson, renderState } from "../shared/dom";
import { renderIssueHeader, type LeanIssue } from "../shared/issue-view";
import { applyInitialHostTheme, watchHostTheme } from "../shared/theme";
import { renderComment, type Comment } from "./render";

interface IssueWithComments {
	issue: LeanIssue;
	comments: Comment[];
}

const root = document.getElementById("root")!;
let current: IssueWithComments | undefined;

function render(data: IssueWithComments): void {
	current = data;
	const comments = data.comments ?? [];
	root.innerHTML = `
		<div class="stack">
			<div class="card">${renderIssueHeader(data.issue)}</div>
			<div class="stack">
				<div class="row"><strong>Comments</strong><span class="muted">(${comments.length})</span></div>
				${comments.length ? comments.map(renderComment).join("") : '<div class="muted">No comments yet.</div>'}
			</div>
			<hr class="divider" />
			<div class="stack">
				<textarea id="reply-text" rows="3" placeholder="Add a comment…"></textarea>
				<div class="row">
					<button class="btn btn-primary" id="reply-submit">Add comment</button>
					<span class="muted" id="reply-status"></span>
				</div>
			</div>
		</div>
	`;

	const submitBtn = document.getElementById("reply-submit") as HTMLButtonElement;
	const textarea = document.getElementById("reply-text") as HTMLTextAreaElement;
	const status = document.getElementById("reply-status")!;

	submitBtn.addEventListener("click", async () => {
		const content = textarea.value.trim();
		if (!content) return;
		const issueIdOrKey = current?.issue.issueKey;
		if (!issueIdOrKey) return;

		submitBtn.disabled = true;
		status.textContent = "Posting…";
		try {
			const postResult = await app.callServerTool({
				name: "postIssueComments",
				arguments: { issueIdOrKey, content },
			});
			const postError = extractError(postResult);
			if (postError) {
				status.textContent = `Error: ${postError}`;
				submitBtn.disabled = false;
				return;
			}

			const refreshed = await app.callServerTool({
				name: "get_issue_with_comments",
				arguments: { issueKey: issueIdOrKey },
			});
			const refreshedData = extractJson<IssueWithComments>(refreshed);
			if (refreshedData) {
				render(refreshedData);
			} else {
				status.textContent = "Comment posted, but couldn't refresh the view.";
				submitBtn.disabled = false;
			}
		} catch (error) {
			status.textContent = `Error: ${error instanceof Error ? error.message : String(error)}`;
			submitBtn.disabled = false;
		}
	});
}

const app = new App({ name: "Backlog Issue Detail", version: "1.0.0" });

watchHostTheme(app);

// Set before connect() so the initial result (from the tool call that opened
// this view) isn't missed.
app.ontoolresult = (result) => {
	const error = extractError(result);
	if (error) {
		renderState(root, error, "error");
		return;
	}
	const data = extractJson<IssueWithComments>(result);
	if (data?.issue) {
		render(data);
	} else {
		renderState(root, "No issue data received.", "error");
	}
};

app
	.connect()
	.then(() => applyInitialHostTheme(app))
	.catch((error) => {
		renderState(root, `Failed to connect: ${error instanceof Error ? error.message : String(error)}`, "error");
	});
