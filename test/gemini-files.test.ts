import { beforeEach, expect, it } from "vitest";
import { GeminiProvider } from "../src/providers/gemini";
import { ProviderError, type GenerateRequest } from "../src/providers/types";
import { geminiText, installFakes, reply, type Fakes } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const request: GenerateRequest = {
	model: "gemini-test",
	system: "",
	messages: [{ role: "user", text: "Hava nasıl?" }],
	effort: "low",
};

const png = { kind: "image" as const, mime: "image/png", name: "a.png", data: new Uint8Array([1, 2, 3]) };
const pdf = { kind: "pdf" as const, mime: "application/pdf", name: "r.pdf", data: new Uint8Array([4, 5]) };
const txt = { kind: "text" as const, mime: "text/plain", name: "n.txt", data: new TextEncoder().encode("3 limon") };

it("sends files before the text of a user turn", async () => {
	fakes.queueGemini(geminiText("Tamam."));
	await new GeminiProvider("key").generate({
		...request,
		messages: [{ role: "user", text: "Bunlara bak.", attachments: [png, pdf, txt] }],
	});
	expect(fakes.calls[0]?.body.input).toEqual([
		{
			type: "user_input",
			content: [
				{ type: "image", data: "AQID", mime_type: "image/png" },
				{ type: "document", data: "BAU=", mime_type: "application/pdf" },
				{ type: "text", text: 'File "n.txt":\n\n3 limon' },
				{ type: "text", text: "Bunlara bak." },
			],
		},
	]);
});

it("adds the search tool and returns the cited pages once each", async () => {
	fakes.queueGemini(
		reply(200, {
			steps: [
				{
					type: "model_output",
					content: [
						{
							type: "text",
							text: "Yağmurlu.",
							annotations: [
								{ type: "url_citation", url: "https://a.example", title: "A" },
								{ type: "url_citation", url: "https://a.example", title: "A" },
								{ type: "url_citation", url: "https://b.example" },
							],
						},
					],
				},
			],
		}),
	);
	const result = await new GeminiProvider("key").generate({ ...request, webSearch: true });
	expect(fakes.calls[0]?.body.tools).toEqual([{ type: "google_search" }]);
	expect(result.sources).toEqual([
		{ title: "A", url: "https://a.example" },
		{ title: "https://b.example", url: "https://b.example" },
	]);
});

it("answers without search when the key may not search", async () => {
	fakes.queueGemini(reply(429, { error: { code: "too_many_requests" } }), geminiText("Aramadan cevap."));
	const result = await new GeminiProvider("key").generate({ ...request, webSearch: true });
	expect(result.text).toBe("Aramadan cevap.");
	expect(fakes.calls[1]?.body.tools).toBeUndefined();

	// The refusal is remembered: the next question goes without the tool straight away.
	fakes.queueGemini(geminiText("Yine aramadan."));
	await new GeminiProvider("key").generate({ ...request, webSearch: true });
	expect(fakes.calls).toHaveLength(3);
	expect(fakes.calls[2]?.body.tools).toBeUndefined();
});

it("transcribes a voice message", async () => {
	fakes.queueGemini(geminiText(" Merhaba. "));
	const text = await new GeminiProvider("key").transcribe("gemini-test", { mime: "audio/ogg", data: new Uint8Array([9]) });
	expect(text).toBe("Merhaba.");
	expect(fakes.calls[0]?.body.input[0].content[1]).toEqual({ type: "audio", data: "CQ==", mime_type: "audio/ogg" });
});

it("reports a failed transcription as a provider error", async () => {
	fakes.queueGemini(reply(500, {}));
	const error = await new GeminiProvider("key")
		.transcribe("gemini-test", { mime: "audio/ogg", data: new Uint8Array([9]) })
		.catch((caught) => caught);
	expect(error).toBeInstanceOf(ProviderError);
});
