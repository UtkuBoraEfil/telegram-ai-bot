import { forgetSearchUnavailable } from "../src/providers/gemini";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env } from "../src/env";

/** The test environment: bindings from wrangler.jsonc plus the fake secrets in vitest.config.ts. */
export const testEnv = env as unknown as Env;

/** A fixed "now" for handlers under test: 10 December 2026, 12:00 UTC. */
export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

// ---- fake Telegram, Gemini and Claude ----

export interface Call {
	url: string;
	headers: Headers;
	/** Parsed JSON body; `any` so tests can look inside freely. */
	body: any;
}

export interface Fakes {
	/** Every outbound request, in order. */
	calls: Call[];
	/** Bodies sent to Telegram; pass a method name to see only that method. */
	telegram(method?: string): any[];
	/** Names of the Telegram methods called, in order. */
	telegramMethods(): string[];
	/** Bodies sent to Gemini. */
	gemini(): any[];
	/** Requests sent to Claude. */
	claude(): Call[];
	/** Makes Telegram answer `ok: false` to this method from now on. */
	failTelegram(method: string): void;
	/** Makes the next `times` Telegram requests fail at network level. */
	breakTelegram(times: number): void;
	/** Makes a file downloadable through getFile and the file URL. */
	addFile(fileId: string, bytes: Uint8Array): void;
	/** File ids downloaded through the file URL, in order. */
	downloads(): string[];
	/** Answers for the next Gemini requests; after that Gemini answers "Cevap". */
	queueGemini(...replies: Reply[]): void;
	/** Answers for the next Claude requests; after that Claude answers "Cevap". */
	queueClaude(...replies: Reply[]): void;
}

/**
 * A canned HTTP answer. Fakes are queued as plain data and turned into a Response inside the
 * fetch stub, because a Response built in the test cannot be read from inside a Durable Object.
 */
export interface Reply {
	status: number;
	body: unknown;
}

export function reply(status: number, body: unknown): Reply {
	return { status, body };
}

export function geminiText(text: string): Reply {
	return reply(200, {
		status: "completed",
		steps: [
			{ type: "thought", signature: "x" },
			{ type: "model_output", content: [{ type: "text", text }] },
		],
		usage: { total_input_tokens: 11, total_output_tokens: 7 },
	});
}

export function claudeText(text: string): Reply {
	return reply(200, {
		id: "msg_test",
		type: "message",
		role: "assistant",
		model: "claude-test",
		content: [{ type: "text", text }],
		stop_reason: "end_turn",
		stop_sequence: null,
		usage: { input_tokens: 13, output_tokens: 5 },
	});
}

export function claudeError(status: number, type: string): Reply {
	return reply(status, { type: "error", error: { type, message: "test" } });
}

/** Replaces global fetch with fakes. Call it in beforeEach; no real network request can leave a test. */
export function installFakes(): Fakes {
	forgetSearchUnavailable();
	const calls: Call[] = [];
	const failing = new Set<string>();
	const geminiQueue: Reply[] = [];
	const claudeQueue: Reply[] = [];
	const files = new Map<string, Uint8Array>();
	let broken = 0;
	let messageId = 1000;

	const FILE_URL = "https://api.telegram.org/file/";
	const telegramCalls = () =>
		calls.filter((call) => call.url.startsWith("https://api.telegram.org/") && !call.url.startsWith(FILE_URL));
	const methodOf = (call: Call) => call.url.split("/").pop() ?? "";

	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		const call: Call = { url: request.url, headers: request.headers, body };
		calls.push(call);

		if (request.url.startsWith(FILE_URL)) {
			const bytes = files.get(request.url.split("/files/").pop() ?? "");
			return bytes ? new Response(bytes) : new Response("not found", { status: 404 });
		}

		if (request.url.startsWith("https://api.telegram.org/")) {
			if (broken > 0) {
				broken--;
				throw new TypeError("network down");
			}
			const method = methodOf(call);
			if (failing.has(method)) {
				return Response.json({ ok: false, error_code: 400, description: `${method} rejected` }, { status: 400 });
			}
			if (method === "getMe") return Response.json({ ok: true, result: { id: 1, is_bot: true, username: "test_bot" } });
			if (method === "getFile") {
				const fileId = String(body?.file_id);
				return files.has(fileId)
					? Response.json({ ok: true, result: { file_id: fileId, file_path: `files/${fileId}` } })
					: Response.json({ ok: false, error_code: 400, description: "Bad Request: invalid file_id" }, { status: 400 });
			}
			if (method === "sendMessage" || method === "sendRichMessage") {
				return Response.json({ ok: true, result: { message_id: messageId++ } });
			}
			return Response.json({ ok: true, result: true });
		}
		if (request.url.startsWith("https://generativelanguage.googleapis.com/")) {
			const next = geminiQueue.shift() ?? geminiText("Cevap");
			return Response.json(next.body, { status: next.status });
		}
		if (request.url.startsWith("https://api.anthropic.com/")) {
			const next = claudeQueue.shift() ?? claudeText("Cevap");
			return Response.json(next.body, { status: next.status });
		}
		throw new Error(`unexpected request to ${request.url}`);
	});

	return {
		calls,
		telegram: (method) =>
			telegramCalls()
				.filter((call) => method === undefined || methodOf(call) === method)
				.map((call) => call.body),
		telegramMethods: () => telegramCalls().map(methodOf),
		gemini: () =>
			calls.filter((call) => call.url.startsWith("https://generativelanguage.googleapis.com/")).map((call) => call.body),
		claude: () => calls.filter((call) => call.url.startsWith("https://api.anthropic.com/")),
		failTelegram: (method) => void failing.add(method),
		breakTelegram: (times) => {
			broken = times;
		},
		addFile: (fileId, bytes) => void files.set(fileId, bytes),
		downloads: () =>
			calls.filter((call) => call.url.startsWith(FILE_URL)).map((call) => call.url.split("/files/").pop() ?? ""),
		queueGemini: (...replies) => void geminiQueue.push(...replies),
		queueClaude: (...replies) => void claudeQueue.push(...replies),
	};
}

// ---- ids ----

let lastUserId = 500_000 + Math.floor(Math.random() * 400_000_000);

/** A Telegram user id no other test has used, so tests never share a Durable Object. */
export function newUserId(): number {
	return ++lastUserId;
}
