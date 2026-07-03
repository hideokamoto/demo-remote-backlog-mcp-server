// Notifies Slack when the OAuth layer rejects a request with an expired or
// otherwise invalid token.
//
// Why this lives here and not in the tool handlers: `@cloudflare/workers-oauth-provider`
// validates the bearer token in its own wrapper layer, before a request ever
// reaches `MyMCP`'s tool handlers (see the library README: "All token
// management is handled automatically... No need to perform any checks of
// your own"). A 401 from an expired/invalid token never touches our code
// unless we hook `OAuthProvider`'s `onError` option.
//
// `onError`'s contract (dist/oauth-provider.js, `createErrorResponse`):
//   const customErrorResponse = this.options.onError?.({ code, description, status, headers, internal? });
//   if (customErrorResponse) return customErrorResponse;
// The call is synchronous and its return value is used directly as a
// `Response | void` — it is never awaited. Returning a Promise here would be
// truthy and get returned as if it were a `Response`, breaking the OAuth
// error flow. So `onError` itself must stay synchronous; this function is
// async and must be scheduled via `ctx.waitUntil(...)` from the caller.
export interface OAuthErrorNotifyEnv {
	OAUTH_KV: KVNamespace;
	SLACK_WEBHOOK_URL?: string;
}

export interface OAuthErrorNotifyOptions {
	workerName: string;
	code: string;
	description: string;
	status: number;
}

// Suppress repeat notifications for the same failure mode for this long, so a
// sustained outage (many requests, all 401ing) doesn't flood Slack. The first
// occurrence in a window is always sent immediately.
const NOTIFY_SUPPRESSION_TTL_SECONDS = 300;
const NOTIFY_SUPPRESSION_KV_KEY = "oauth-error-notify:invalid_token";

/**
 * Sends a Slack notification for `invalid_token` OAuth errors (expired or
 * otherwise invalid bearer tokens). No-ops for other error codes, and for
 * `invalid_token` when SLACK_WEBHOOK_URL isn't configured.
 */
export async function notifyOAuthTokenError(
	env: OAuthErrorNotifyEnv,
	options: OAuthErrorNotifyOptions,
): Promise<void> {
	if (options.code !== "invalid_token") {
		return;
	}
	if (!env.SLACK_WEBHOOK_URL) {
		console.warn("SLACK_WEBHOOK_URL is not set; skipping OAuth error Slack notification.");
		return;
	}

	const alreadyNotified = await env.OAUTH_KV.get(NOTIFY_SUPPRESSION_KV_KEY);
	if (alreadyNotified) {
		return;
	}
	await env.OAUTH_KV.put(NOTIFY_SUPPRESSION_KV_KEY, "1", {
		expirationTtl: NOTIFY_SUPPRESSION_TTL_SECONDS,
	});

	const occurredAt = new Date().toISOString();
	const text =
		`:rotating_light: *OAuth token error* on \`${options.workerName}\`\n` +
		`*Time:* ${occurredAt}\n` +
		`*Code:* ${options.code} (HTTP ${options.status})\n` +
		`*Description:* ${options.description}`;

	try {
		const response = await fetch(env.SLACK_WEBHOOK_URL, {
			body: JSON.stringify({ text }),
			headers: { "Content-Type": "application/json" },
			method: "POST",
		});
		if (!response.ok) {
			console.warn(
				`Failed to send Slack OAuth error notification: ${response.status} ${await response.text()}`,
			);
		}
	} catch (error) {
		console.warn(
			`Failed to send Slack OAuth error notification: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

// The library's default `invalid_token` body is terse and English-only
// ("Missing or invalid access token" / "Access token expired" / ...), which
// is what the agent UI (Claude etc.) was surfacing as an opaque generic
// failure instead of something a user could act on. Overriding it here is
// safe: MCP/OAuth clients key their re-authentication flow off the 401
// status and the `WWW-Authenticate` header (which we pass through
// unchanged, including its RFC 9728 `resource_metadata` link) — not off the
// wording of `error_description` — so rewriting the message doesn't affect
// that mechanism, only what a human sees.
const AUTH_REQUIRED_MESSAGE =
	"認証が必要です。この MCP 接続を一度削除し、再度接続して認証をやり直してください。" +
	" (Authentication required: this access token is missing, invalid, or expired." +
	" Please reconnect / re-authenticate this MCP connector.)";

export interface AuthRequiredResponseOptions {
	status: number;
	headers: Record<string, string>;
}

/**
 * Builds a replacement response for `invalid_token` errors with a
 * human-readable `error_description`, preserving the original status and
 * headers (notably `WWW-Authenticate`, which drives client re-auth).
 */
export function buildAuthRequiredErrorResponse({ status, headers }: AuthRequiredResponseOptions): Response {
	return new Response(JSON.stringify({ error: "invalid_token", error_description: AUTH_REQUIRED_MESSAGE }), {
		headers: { "Content-Type": "application/json", ...headers },
		status,
	});
}

// Matches `OAuthProvider`'s `onError` option shape (see the contract note at
// the top of this file): called synchronously, return value used as-is.
export interface OAuthErrorInfo {
	status: number;
	code: string;
	description: string;
	headers: Record<string, string>;
}

// Only the one method `onError` actually needs — kept minimal (rather than
// importing Cloudflare's `ExecutionContext` type) so this module, and its
// tests, have no dependency on the Workers runtime.
export interface WaitUntilCtx {
	waitUntil(promise: Promise<unknown>): void;
}

/**
 * Builds the `onError` callback passed to `OAuthProvider`. Extracted into a
 * plain function (independent of `MyMCP`/`agents/mcp`, which pull in
 * `cloudflare:workers` and can't be imported outside a Workers runtime) so
 * the actual 401-handling behavior — what a client trying an expired token
 * gets back, and that Slack gets notified — is directly unit-testable.
 */
export function createOAuthErrorHandler(
	env: OAuthErrorNotifyEnv,
	ctx: WaitUntilCtx,
	options: { workerName: string },
) {
	return ({ status, code, description, headers }: OAuthErrorInfo): Response | void => {
		// Preserve the library's default behavior (Observability needs this for
		// post-incident log inspection) regardless of error code.
		console.warn(`OAuth error response: ${status} ${code} - ${description}`);
		if (code !== "invalid_token") {
			return;
		}
		// Both channels, not either/or: page a human via Slack (async,
		// backgrounded via waitUntil since onError itself must stay
		// synchronous), AND make the MCP client's own error response say
		// "authentication required" in plain language, since the agent UI
		// (Claude etc.) is what the user is actually looking at.
		ctx.waitUntil(
			notifyOAuthTokenError(env, { code, description, status, workerName: options.workerName }),
		);
		return buildAuthRequiredErrorResponse({ headers, status });
	};
}
