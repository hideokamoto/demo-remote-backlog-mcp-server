import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildAuthRequiredErrorResponse, createOAuthErrorHandler, notifyOAuthTokenError } from "./oauth-error-notifier";

// ---------------------------------------------------------------------------
// notifyOAuthTokenError
//
// Fires a Slack notification the first time an `invalid_token` OAuth error
// occurs, then suppresses repeats for a cooldown window via OAUTH_KV. Other
// error codes and missing configuration are no-ops.
// ---------------------------------------------------------------------------

/** Build a fake KVNamespace backed by an in-memory map. */
function makeKv() {
	const store = new Map<string, string>();
	const kv = {
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		put: vi.fn(async (key: string, value: string) => {
			store.set(key, value);
		}),
	};
	return { kv, store };
}

describe("notifyOAuthTokenError", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;
	let fetchSpy: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

	beforeEach(() => {
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));
	});
	afterEach(() => {
		warnSpy.mockRestore();
		fetchSpy.mockRestore();
	});

	it("sends a Slack notification on the first invalid_token error", async () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };

		await notifyOAuthTokenError(env, {
			code: "invalid_token",
			description: "Missing or invalid access token",
			status: 401,
			workerName: "demo-remote-backlog-mcp-server",
		});

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe("https://hooks.slack.example/xyz");
		const body = JSON.parse((init as RequestInit).body as string);
		expect(body.text).toContain("demo-remote-backlog-mcp-server");
		expect(body.text).toContain("invalid_token");
		expect(body.text).toContain("Missing or invalid access token");
	});

	it("does not notify for non-invalid_token error codes", async () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };

		await notifyOAuthTokenError(env, {
			code: "invalid_client",
			description: "Unknown client",
			status: 401,
			workerName: "demo-remote-backlog-mcp-server",
		});

		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("skips silently (with a warning) when SLACK_WEBHOOK_URL is not configured", async () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never };

		await notifyOAuthTokenError(env, {
			code: "invalid_token",
			description: "Invalid access token",
			status: 401,
			workerName: "demo-remote-backlog-mcp-server",
		});

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("SLACK_WEBHOOK_URL is not set"));
	});

	it("suppresses repeat notifications within the cooldown window", async () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };

		await notifyOAuthTokenError(env, {
			code: "invalid_token",
			description: "Invalid access token",
			status: 401,
			workerName: "demo-remote-backlog-mcp-server",
		});
		await notifyOAuthTokenError(env, {
			code: "invalid_token",
			description: "Invalid access token",
			status: 401,
			workerName: "demo-remote-backlog-mcp-server",
		});

		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it("logs a warning instead of throwing when the Slack webhook call fails", async () => {
		fetchSpy.mockRejectedValueOnce(new Error("network down"));
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };

		await expect(
			notifyOAuthTokenError(env, {
				code: "invalid_token",
				description: "Invalid access token",
				status: 401,
				workerName: "demo-remote-backlog-mcp-server",
			}),
		).resolves.toBeUndefined();

		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("network down"));
	});
});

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
		const response = buildAuthRequiredErrorResponse({ headers: {}, status: 401 });
		const body = (await response.json()) as { error: string; error_description: string };
		expect(response.status).toBe(401);
		expect(body.error_description.length).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// createOAuthErrorHandler
//
// This builds the exact function passed as `OAuthProvider`'s `onError`
// option — the actual behavior a client sees when a 401 happens. Testing it
// directly (rather than only its two building blocks above) is what proves
// the wiring is correct: that hitting a real "missing/invalid/expired
// token" case both (a) returns the human-readable response body and (b)
// schedules the Slack push, in one synchronous call, matching
// `@cloudflare/workers-oauth-provider`'s actual contract
// (`this.options.onError?.(...)`, return value used without awaiting).
//
// `./index` (the real request entry point) can't be imported directly in a
// plain Node test: it transitively pulls in `agents/mcp` -> `agents`, which
// imports `cloudflare:workers`/`cloudflare:email` and expects a global
// `WebSocket` — none of which exist outside workerd. Extracting this
// factory keeps the actual 401-response-building logic import-free and
// directly testable instead.
// ---------------------------------------------------------------------------
describe("createOAuthErrorHandler", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;
	let fetchSpy: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

	beforeEach(() => {
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));
	});
	afterEach(() => {
		warnSpy.mockRestore();
		fetchSpy.mockRestore();
	});

	/** Fake ExecutionContext that records waitUntil'd promises so tests can await them. */
	function makeCtx() {
		const pending: Promise<unknown>[] = [];
		return {
			ctx: { waitUntil: (p: Promise<unknown>) => pending.push(p) },
			drain: () => Promise.all(pending),
		};
	}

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
		it(`turns a real 401 (${label}) into the auth-required body and a Slack push`, async () => {
			const { kv } = makeKv();
			const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };
			const { ctx, drain } = makeCtx();
			const handler = createOAuthErrorHandler(env, ctx, { workerName: "demo-remote-backlog-mcp-server" });

			const result = handler({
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
			const body = (await result?.json()) as { error: string; error_description: string };
			expect(body.error).toBe("invalid_token");
			expect(body.error_description).toContain("認証が必要です");

			await drain();
			expect(fetchSpy).toHaveBeenCalledTimes(1);
			const [, init] = fetchSpy.mock.calls[0];
			const slackBody = JSON.parse((init as RequestInit).body as string);
			expect(slackBody.text).toContain(description);
		});
	}

	it("does not schedule waitUntil or replace the response for non-invalid_token errors", () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never, SLACK_WEBHOOK_URL: "https://hooks.slack.example/xyz" };
		const { ctx } = makeCtx();
		const waitUntilSpy = vi.spyOn(ctx, "waitUntil");
		const handler = createOAuthErrorHandler(env, ctx, { workerName: "demo-remote-backlog-mcp-server" });

		const result = handler({
			code: "invalid_client",
			description: "Unknown client",
			headers: {},
			status: 401,
		});

		expect(result).toBeUndefined();
		expect(waitUntilSpy).not.toHaveBeenCalled();
	});

	it("always logs via console.warn regardless of error code (Observability needs this)", () => {
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never };
		const { ctx } = makeCtx();
		const handler = createOAuthErrorHandler(env, ctx, { workerName: "demo-remote-backlog-mcp-server" });

		handler({ code: "invalid_request", description: "bad request", headers: {}, status: 400 });

		expect(warnSpy).toHaveBeenCalledWith(
			expect.stringContaining("OAuth error response: 400 invalid_request - bad request"),
		);
	});

	it("is called synchronously and its return value is used without awaiting, matching the library's actual contract", () => {
		// This mirrors @cloudflare/workers-oauth-provider's createErrorResponse:
		//   const customErrorResponse = this.options.onError?.({ ... });
		//   if (customErrorResponse) return customErrorResponse;
		// If createOAuthErrorHandler ever became async, `customErrorResponse`
		// would be a (truthy) Promise here instead of a Response, which the
		// library would return as-is — silently breaking every 401. Asserting
		// the handler's return value is a plain Response, not a Promise, guards
		// against that regression.
		const { kv } = makeKv();
		const env = { OAUTH_KV: kv as never };
		const { ctx } = makeCtx();
		const handler = createOAuthErrorHandler(env, ctx, { workerName: "demo-remote-backlog-mcp-server" });

		const result = handler({ code: "invalid_token", description: "Access token expired", headers: {}, status: 401 });
		const customErrorResponse = result;

		expect(customErrorResponse).not.toBeInstanceOf(Promise);
		if (customErrorResponse) {
			expect(customErrorResponse).toBeInstanceOf(Response);
		}
	});
});
