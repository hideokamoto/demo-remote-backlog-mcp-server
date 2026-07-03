import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { notifyOAuthTokenError } from "./oauth-error-notifier";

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
			workerName: "my-personal-mcp-server",
		});

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe("https://hooks.slack.example/xyz");
		const body = JSON.parse((init as RequestInit).body as string);
		expect(body.text).toContain("my-personal-mcp-server");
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
			workerName: "my-personal-mcp-server",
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
			workerName: "my-personal-mcp-server",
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
			workerName: "my-personal-mcp-server",
		});
		await notifyOAuthTokenError(env, {
			code: "invalid_token",
			description: "Invalid access token",
			status: 401,
			workerName: "my-personal-mcp-server",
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
				workerName: "my-personal-mcp-server",
			}),
		).resolves.toBeUndefined();

		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("network down"));
	});
});
