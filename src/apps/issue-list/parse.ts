export interface ContentBlock {
	type: string;
	text?: string;
	uri?: string;
	name?: string;
}

export interface ToolResultLike {
	content?: ContentBlock[];
	isError?: boolean;
}

export interface IssueRow {
	key: string;
	summary: string;
}

/**
 * `getIssues` returns a summary text block plus one `resource_link` block per
 * issue (`name` formatted as "KEY: summary", `uri` as `backlog://issues/{key}`).
 * Splits that back out into a table-friendly `{ key, summary }[]`.
 */
export function extractIssueRows(result: ToolResultLike | undefined): { summary: string; issues: IssueRow[] } {
	const content = result?.content ?? [];
	const summaryText = content.find((c) => c.type === "text")?.text;
	const issues = content
		.filter((c): c is ContentBlock & { uri: string; name: string } => c.type === "resource_link" && typeof c.uri === "string")
		.map((link) => {
			const separator = (link.name ?? "").indexOf(": ");
			const key = separator >= 0 ? link.name!.slice(0, separator) : link.uri.replace("backlog://issues/", "");
			const summary = separator >= 0 ? link.name!.slice(separator + 2) : (link.name ?? "");
			return { key, summary };
		});
	return { summary: summaryText ?? `Found ${issues.length} issue(s).`, issues };
}
