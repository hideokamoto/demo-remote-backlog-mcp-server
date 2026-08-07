import { applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

function applyHostContext(ctx: McpUiHostContext | undefined): void {
	if (!ctx) return;
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
	if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

/**
 * Wires the app to track the host's theme/CSS variables/fonts as they change.
 * Must be called before `app.connect()` so the initial `host-context-changed`
 * notification isn't missed.
 */
export function watchHostTheme(app: App): void {
	app.onhostcontextchanged = (ctx) => applyHostContext(ctx);
}

/**
 * Applies whatever host context is already available. Call after
 * `await app.connect()` resolves, since `getHostContext()` is empty before then.
 */
export function applyInitialHostTheme(app: App): void {
	applyHostContext(app.getHostContext());
}
