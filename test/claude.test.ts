import { beforeEach, expect, it } from "vitest";
import { ClaudeProvider } from "../src/providers/claude";
import { ProviderError, type GenerateRequest } from "../src/providers/types";
import { claudeError, claudeText, installFakes, reply, type Fakes, type Reply } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const request: GenerateRequest = {
	model: "claude-test",
	system: "Kısa cevap ver.",
	messages: [
		{ role: "user", text: "Adım Deniz." },
		{ role: "assistant", text: "Memnun oldum." },
		{ role: "user", text: "Adım neydi?" },
	],
	effort: "medium",
};

async function kindOf(response: Reply): Promise<string> {
	fakes.queueClaude(response);
	const error = await new ClaudeProvider("key").generate(request).catch((caught) => caught);
	expect(error).toBeInstanceOf(ProviderError);
	return error.kind;
}

it("sends the history through the Messages API", async () => {
	fakes.queueClaude(claudeText("Deniz."));
	const result = await new ClaudeProvider("sk-test").generate(request);

	expect(result).toEqual({ text: "Deniz.", sources: [], usage: { inputTokens: 13, outputTokens: 5 } });
	const call = fakes.claude()[0];
	expect(call?.url).toBe("https://api.anthropic.com/v1/messages");
	expect(call?.headers.get("authorization")).toBe("Bearer sk-test");
	expect(call?.headers.get("anthropic-workspace-id")).toBeNull();
	expect(call?.body).toEqual({
		model: "claude-test",
		max_tokens: 16000,
		system: "Kısa cevap ver.",
		output_config: { effort: "medium" },
		messages: [
			{ role: "user", content: "Adım Deniz." },
			{ role: "assistant", content: "Memnun oldum." },
			{ role: "user", content: "Adım neydi?" },
		],
	});
});

it("adds the workspace header when a workspace id is given", async () => {
	await new ClaudeProvider("sk-test", "wrkspc_1").generate(request);
	expect(fakes.claude()[0]?.headers.get("anthropic-workspace-id")).toBe("wrkspc_1");
});

it("asks for the server-side refusal fallback only when the model is marked for it", async () => {
	await new ClaudeProvider("sk-test").generate({ ...request, refusalFallback: true });
	const call = fakes.claude()[0];
	expect(call?.body.fallbacks).toBe("default");
	expect(call?.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
});

it("maps HTTP errors to error kinds", async () => {
	expect(await kindOf(claudeError(529, "overloaded_error"))).toBe("overloaded");
	expect(await kindOf(claudeError(500, "api_error"))).toBe("overloaded");
	expect(await kindOf(claudeError(429, "rate_limit_error"))).toBe("rate_limited");
	expect(await kindOf(claudeError(401, "authentication_error"))).toBe("auth");
	expect(await kindOf(claudeError(403, "permission_error"))).toBe("auth");
	expect(await kindOf(claudeError(402, "billing_error"))).toBe("no_credit");
	expect(await kindOf(claudeError(400, "invalid_request_error"))).toBe("bad_request");
});

it("reports a refusal instead of returning an empty answer", async () => {
	const refusal = reply(200, {
		id: "msg_test",
		type: "message",
		role: "assistant",
		model: "claude-test",
		content: [],
		stop_reason: "refusal",
		stop_sequence: null,
		usage: { input_tokens: 3, output_tokens: 0 },
	});
	expect(await kindOf(refusal)).toBe("refused");
});
