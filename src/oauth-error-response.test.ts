import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildAuthRequiredErrorResponse, handleOAuthError } from "./oauth-error-response";

// ---------------------------------------------------------------------------
// buildAuthRequiredErrorResponse
//
// Replaces the library's terse, English-only invalid_token body with a
// human-readable "authentication required" message, while preserving the
// status and headers (notably WWW-Authenticate, which drives MCP client
// re-auth) so it stays a drop-in replacement for the default response.
// ---------------------------------------------------------------------------
describe("buildAuthRequiredErrorResponse", () => {
	it("returns a human-readable error_description while preserving status and headers", async () => {
		const response = buildAuthRequiredErrorResponse({
			headers: {
				"WWW-Authenticate": 'Bearer error="invalid_token", resource_metadata="https://example.com/.well-known/oauth-protected-resource/mcp"',
			},
			status: 401,
		});

		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata");
		expect(response.headers.get("Content-Type")).toBe("application/json");

		const body = (await response.json()) as { error: string; error_description: string };
		expect(body.error).toBe("invalid_token");
		expect(body.error_description).toContain("認証が必要です");
	});

	it("does not require any headers to be present", async () => {
		const response = buildAuthRequiredErrorResponse({ status: 401 });
		const body = (await response.json()) as { error: string; error_description: string };
		expect(response.status).toBe(401);
		expect(body.error_description.length).toBeGreaterThan(0);
	});

	it("forces Content-Type to application/json even if the original headers set a different, differently-cased value", async () => {
		// Regression test for a review finding: naive `{ "Content-Type": ...,
		// ...headers }` spreading is case-sensitive, so a lowercase
		// `content-type` from the caller would survive as a second, distinct
		// header alongside our `Content-Type`, and depending on which one a
		// given client reads, it could see the wrong content type for this
		// JSON body.
		const response = buildAuthRequiredErrorResponse({
			headers: { "content-type": "text/plain" },
			status: 401,
		});

		expect(response.headers.get("Content-Type")).toBe("application/json");
		expect([...response.headers.entries()].filter(([key]) => key.toLowerCase() === "content-type")).toHaveLength(1);
	});

	it("drops a stale Content-Length from the original headers instead of mismatching the new JSON body", () => {
		// Regression test for a review finding: the original error's
		// Content-Length (measured against a different, shorter/longer body)
		// must not survive onto this response, or clients relying on it would
		// truncate the body or hang waiting for bytes that never arrive.
		const response = buildAuthRequiredErrorResponse({
			headers: { "Content-Length": "3" },
			status: 401,
		});

		expect(response.headers.has("Content-Length")).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// handleOAuthError
//
// This is the exact function passed as `OAuthProvider`'s `onError` option —
// the actual behavior a client sees when a 401 happens. Testing it directly
// (rather than only buildAuthRequiredErrorResponse in isolation) proves the
// invalid_token branch is wired correctly and that other error codes are
// left untouched.
//
// `./index` (the real request entry point) can't be imported directly in a
// plain Node test: it transitively pulls in `agents/mcp` -> `agents`, which
// imports `cloudflare:workers`/`cloudflare:email` and expects a global
// `WebSocket` — none of which exist outside workerd. Keeping this function
// free of any MyMCP/agents dependency is what makes it directly testable.
// ---------------------------------------------------------------------------
describe("handleOAuthError", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		warnSpy.mockRestore();
	});

	// Simulates the four ways `handleApiRequest` in
	// @cloudflare/workers-oauth-provider actually produces a 401: missing
	// Authorization header, unrecognized token, expired token, audience
	// mismatch — all reported with code "invalid_token" and a
	// WWW-Authenticate header carrying the RFC 9728 resource_metadata link.
	const REAL_INVALID_TOKEN_CASES = [
		{ description: "Missing or invalid access token", label: "missing Authorization header" },
		{ description: "Invalid access token", label: "unrecognized token" },
		{ description: "Access token expired", label: "expired token" },
		{ description: "Token audience does not match resource server", label: "audience mismatch" },
	];

	for (const { description, label } of REAL_INVALID_TOKEN_CASES) {
		it(`turns a real 401 (${label}) into the auth-required body`, () => {
			const result = handleOAuthError({
				code: "invalid_token",
				description,
				headers: {
					"WWW-Authenticate":
						'Bearer error="invalid_token", resource_metadata="https://worker.example/.well-known/oauth-protected-resource/mcp"',
				},
				status: 401,
			});

			expect(result).toBeInstanceOf(Response);
			expect(result?.status).toBe(401);
			expect(result?.headers.get("WWW-Authenticate")).toContain("resource_metadata");
		});
	}

	it("does not replace the response for non-invalid_token errors", () => {
		const result = handleOAuthError({
			code: "invalid_client",
			description: "Unknown client",
			headers: {},
			status: 401,
		});

		expect(result).toBeUndefined();
	});

	it("does not throw when headers is omitted", () => {
		const result = handleOAuthError({ code: "invalid_token", description: "Access token expired", status: 401 });

		expect(result).toBeInstanceOf(Response);
	});

	it("always logs via console.warn regardless of error code (Observability needs this)", () => {
		handleOAuthError({ code: "invalid_request", description: "bad request", headers: {}, status: 400 });

		expect(warnSpy).toHaveBeenCalledWith(
			expect.stringContaining("OAuth error response: 400 invalid_request - bad request"),
		);
	});

	it("returns a plain Response, not a Promise, matching the library's synchronous, non-awaited onError contract", () => {
		// Mirrors @cloudflare/workers-oauth-provider's createErrorResponse:
		//   const customErrorResponse = this.options.onError?.({ ... });
		//   if (customErrorResponse) return customErrorResponse;
		// If handleOAuthError ever became async, `customErrorResponse` would be
		// a (truthy) Promise here instead of a Response, and the library would
		// return that Promise as-is — silently breaking every 401.
		const result = handleOAuthError({ code: "invalid_token", description: "Access token expired", headers: {}, status: 401 });

		expect(result).not.toBeInstanceOf(Promise);
		expect(result).toBeInstanceOf(Response);
	});
});
