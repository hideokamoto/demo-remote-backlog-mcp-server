import { escapeHtml, formatDateTime } from "../shared/dom";
import { renderIssueHeader, type LeanIssue } from "../shared/issue-view";

export interface Comment {
	id: number;
	content: string;
	createdUser?: { name?: string } | null;
	created?: string | null;
}

export interface IssueWithComments {
	issue: LeanIssue;
	comments: Comment[];
}

export function renderComment(comment: Comment): string {
	return `
		<div class="comment">
			<div class="row muted">
				<strong>${escapeHtml(comment.createdUser?.name ?? "Unknown")}</strong>
				<span>${formatDateTime(comment.created)}</span>
			</div>
			<pre class="prewrap">${escapeHtml(comment.content)}</pre>
		</div>
	`;
}

/**
 * Builds the issue page's HTML (header card, comments, reply form). Pure —
 * `main.ts` assigns it to the DOM and wires up the reply form's listeners,
 * which need real DOM refs and can't live here.
 */
export function renderIssuePage(data: IssueWithComments): string {
	const comments = data.comments ?? [];
	return `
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
}
