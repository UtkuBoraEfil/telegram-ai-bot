import { beforeEach, expect, it } from "vitest";
import { ClaudeProvider } from "../src/providers/claude";
import type { GenerateRequest } from "../src/providers/types";
import { claudeText, installFakes, reply, type Fakes, type Reply } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const request: GenerateRequest = {
	model: "claude-test",
	system: "",
	messages: [{ role: "user", text: "Hava nasıl?" }],
	effort: "low",
};

const png = { kind: "image" as const, mime: "image/png", name: "a.png", data: new Uint8Array([1, 2, 3]) };
const pdf = { kind: "pdf" as const, mime: "application/pdf", name: "r.pdf", data: new Uint8Array([4, 5]) };
const txt = { kind: "text" as const, mime: "text/plain", name: "n.txt", data: new TextEncoder().encode("3 limon") };

it("sends files as image and document blocks before the text", async () => {
	fakes.queueClaude(claudeText("Tamam."));
	await new ClaudeProvider("sk").generate({
		...request,
		messages: [{ role: "user", text: "Bunlara bak.", attachments: [png, pdf, txt] }],
	});
	expect(fakes.claude()[0]?.body.messages[0].content).toEqual([
		{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
		{ type: "document", source: { type: "base64", media_type: "application/pdf", data: "BAU=" } },
		{ type: "document", title: "n.txt", source: { type: "text", media_type: "text/plain", data: "3 limon" } },
		{ type: "text", text: "Bunlara bak." },
	]);
});

function searchReply(stop: string, content: unknown[], extra: Record<string, unknown> = {}): Reply {
	return reply(200, {
		...extra,
		id: "msg",
		type: "message",
		role: "assistant",
		model: "claude-test",
		content,
		stop_reason: stop,
		stop_sequence: null,
		usage: { input_tokens: 100, output_tokens: 10 },
	});
}

const results = {
	type: "web_search_tool_result",
	tool_use_id: "t",
	content: [
		{ type: "web_search_result", url: "https://a.example", title: "A", encrypted_content: "x" },
		{ type: "web_search_result", url: "https://b.example", title: "B", encrypted_content: "x" },
	],
};

it("adds the search tool and lists cited pages", async () => {
	fakes.queueClaude(
		searchReply("end_turn", [
			results,
			{ type: "text", text: "Güneşli.", citations: [{ type: "web_search_result_location", url: "https://b.example", title: "B", cited_text: "", encrypted_index: "" }] },
		]),
	);
	const result = await new ClaudeProvider("sk").generate({ ...request, webSearch: true });
	expect(fakes.claude()[0]?.body.tools).toEqual([{ type: "web_search_20260318", name: "web_search", max_uses: 3 }]);
	expect(result.sources).toEqual([{ title: "B", url: "https://b.example" }]);
});

it("falls back to the top search results when nothing is cited", async () => {
	fakes.queueClaude(searchReply("end_turn", [results, { type: "text", text: "Güneşli." }]));
	const result = await new ClaudeProvider("sk").generate({ ...request, webSearch: true });
	expect(result.sources.map((source) => source.url)).toEqual(["https://a.example", "https://b.example"]);
});

it("continues a paused search turn in the same container and adds up the usage", async () => {
	fakes.queueClaude(
		searchReply("pause_turn", [results], { container: { id: "cont_1", expires_at: "2026-12-10T12:00:00Z" } }),
		searchReply("end_turn", [{ type: "text", text: "Bitti." }]),
	);
	const result = await new ClaudeProvider("sk").generate({ ...request, webSearch: true });
	expect(result.text).toBe("Bitti.");
	expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 20 });
	const [first, second] = fakes.claude().map((call) => call.body);
	expect(first.container).toBeUndefined();
	expect(second.container).toBe("cont_1");
	expect(second.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "web_search_tool_result" }] });
	// The tools stay the same in every round.
	expect(second.tools).toEqual(first.tools);
});
