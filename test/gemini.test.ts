import { beforeEach, expect, it } from "vitest";
import { GeminiProvider } from "../src/providers/gemini";
import { ProviderError, type GenerateRequest } from "../src/providers/types";
import { geminiText, installFakes, reply, type Fakes, type Reply } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const request: GenerateRequest = {
	model: "gemini-test",
	system: "Kısa cevap ver.",
	messages: [
		{ role: "user", text: "Adım Deniz." },
		{ role: "assistant", text: "Memnun oldum." },
		{ role: "user", text: "Adım neydi?" },
	],
	effort: "low",
};

async function kindOf(response: Reply): Promise<string> {
	fakes.queueGemini(response);
	const error = await new GeminiProvider("key").generate(request).catch((caught) => caught);
	expect(error).toBeInstanceOf(ProviderError);
	return error.kind;
}

it("sends the whole history as steps, statelessly", async () => {
	fakes.queueGemini(geminiText("Deniz."));
	const result = await new GeminiProvider("the-key").generate(request);

	expect(result).toEqual({ text: "Deniz.", sources: [], usage: { inputTokens: 11, outputTokens: 7 } });
	const call = fakes.calls[0];
	expect(call?.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
	expect(call?.headers.get("x-goog-api-key")).toBe("the-key");
	expect(call?.headers.get("Api-Revision")).toBe("2026-05-20");
	expect(call?.body).toEqual({
		model: "gemini-test",
		store: false,
		system_instruction: "Kısa cevap ver.",
		generation_config: { thinking_level: "low" },
		input: [
			{ type: "user_input", content: "Adım Deniz." },
			{ type: "model_output", content: [{ type: "text", text: "Memnun oldum." }] },
			{ type: "user_input", content: "Adım neydi?" },
		],
	});
});

it("leaves out an empty system instruction", async () => {
	await new GeminiProvider("key").generate({ ...request, system: "" });
	expect("system_instruction" in fakes.gemini()[0]).toBe(false);
});

it("maps HTTP errors to error kinds", async () => {
	expect(await kindOf(reply(503, { error: { code: "service_unavailable" } }))).toBe("overloaded");
	expect(await kindOf(reply(429, { error: {} }))).toBe("rate_limited");
	expect(await kindOf(reply(403, { error: {} }))).toBe("auth");
	expect(await kindOf(reply(402, { error: {} }))).toBe("no_credit");
	expect(await kindOf(reply(404, { error: { code: "not_found" } }))).toBe("bad_request");
});

it("recognises an invalid key, which arrives as a 400 inside an array", async () => {
	const body = [{ error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }];
	expect(await kindOf(reply(400, body))).toBe("auth");
});

it("treats an answer without text as a refusal", async () => {
	expect(await kindOf(reply(200, { status: "incomplete", steps: [{ type: "thought" }] }))).toBe("refused");
});
