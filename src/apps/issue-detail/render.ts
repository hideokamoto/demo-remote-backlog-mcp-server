import { escapeHtml, formatDateTime } from "../shared/dom";

export interface Comment {
	id: number;
	content: string;
	createdUser?: { name?: string } | null;
	created?: string | null;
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
