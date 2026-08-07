// Builds a human-readable "authentication required" response for OAuth
// `invalid_token` errors (expired or otherwise invalid bearer tokens).
//
// Why this lives here and not in the tool handlers: `@cloudflare/workers-oauth-provider`
// validates the bearer token in its own wrapper layer, before a request ever
// reaches the MCP server's tool handlers (see the library README: "All token
// management is handled automatically... No need to perform any checks of
// your own"). A 401 from an expired/invalid token never touches our code
// unless we hook `OAuthProvider`'s `onError` option.
//
// `onError`'s contract (dist/oauth-provider.js, `createErrorResponse`):
//   const customErrorResponse = this.options.onError?.({ code, description, status, headers, internal? });
//   if (customErrorResponse) return customErrorResponse;
// Called synchronously; the return value is used as-is (never awaited).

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
	headers?: Record<string, string>;
}

/**
 * Builds a replacement response for `invalid_token` errors with a
 * human-readable `error_description`, preserving the original status and
 * headers (notably `WWW-Authenticate`, which drives client re-auth) — except
 * `Content-Length`, which is dropped, and `Content-Type`, which is forced to
 * `application/json`. Both via the `Headers` class so this is
 * case-insensitive (plain object spreading isn't: `content-type` and
 * `Content-Type` would coexist as distinct keys). This response always ships
 * its own JSON body, so keeping the caller's versions would either mislabel
 * the content type or leave a stale length that doesn't match the new body,
 * causing clients to truncate or hang. None of `OAuthProvider`'s current
 * `invalid_token` call sites pass either header, but nothing guarantees that
 * stays true.
 */
export function buildAuthRequiredErrorResponse({ status, headers }: AuthRequiredResponseOptions): Response {
	const responseHeaders = new Headers(headers);
	responseHeaders.delete("Content-Length");
	responseHeaders.set("Content-Type", "application/json");
	return new Response(JSON.stringify({ error: "invalid_token", error_description: AUTH_REQUIRED_MESSAGE }), {
		headers: responseHeaders,
		status,
	});
}

// Matches `OAuthProvider`'s `onError` option shape.
export interface OAuthErrorInfo {
	status: number;
	code: string;
	description: string;
	headers?: Record<string, string>;
}

/**
 * The `onError` callback passed to `OAuthProvider`. Logs every error
 * (Observability needs this for post-incident log inspection, same as the
 * library's own default `onError`) and, for `invalid_token` specifically,
 * replaces the default body with a human-readable message.
 */
export function handleOAuthError({ status, code, description, headers }: OAuthErrorInfo): Response | void {
	console.warn(`OAuth error response: ${status} ${code} - ${description}`);
	if (code !== "invalid_token") {
		return;
	}
	return buildAuthRequiredErrorResponse({ headers, status });
}
