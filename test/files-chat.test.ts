import { beforeEach, expect, it, vi } from "vitest";
import { handleChat, withSources } from "../src/chat";
import { handleUpdate } from "../src/commands";
import type { Env } from "../src/env";
import { t } from "../src/i18n";
import type { TgMessage } from "../src/telegram";
import { geminiText, inBot, installFakes, newUserId, reply, textUpdate, type Fakes, type UpdateOptions } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

async function send(userId: number, text: string | undefined, options: UpdateOptions = {}) {
	await inBot(userId, (bot) => handleUpdate(bot, textUpdate(userId, text, options)));
}

async function ask(userId: number, text: string, env: Partial<Env> = {}) {
	const message = textUpdate(userId, text).message;
	if (!message) throw new Error("no message");
	await inBot(userId, (bot) => handleChat(bot, message, "tr", { text, files: [] }), env);
}

const lastText = () => fakes.telegram("sendMessage").at(-1)?.text;

const photo = (fileId: string) => [{ file_id: fileId, width: 800, height: 600, file_size: 3 }];

it("sends a photo with its caption to the model and remembers it for the next question", async () => {
	const user = newUserId();
	fakes.addFile("p1", new Uint8Array([1, 2, 3]));
	await send(user, undefined, { extra: { photo: photo("p1"), caption: "Bu ne?" } });
	expect(fakes.gemini()[0].input.at(-1).content).toEqual([
		{ type: "image", data: "AQID", mime_type: "image/jpeg" },
		{ type: "text", text: "Bu ne?" },
	]);

	await send(user, "Rengi ne?");
	const input = fakes.gemini()[1].input;
	expect(input[0].content[0]).toEqual({ type: "image", data: "AQID", mime_type: "image/jpeg" });
	expect(input.at(-1)).toEqual({ type: "user_input", content: "Rengi ne?" });
});

it("refuses an album whose files together go over the request limit", async () => {
	const user = newUserId();
	const big = (id: string, size?: number) => textUpdate(user, undefined, { extra: { document: { file_id: id, file_name: `${id}.pdf`, file_size: size } } });
	// The second file reports no size, which counts as a PDF's full 10 MB.
	await inBot(user, (bot) => handleUpdate(bot, big("a", 8 * 1024 * 1024), [big("b").message as TgMessage]));
	expect(lastText()).toBe(t("tr", "files_too_big_total", { mb: 14 }));
	expect(fakes.downloads()).toEqual([]);
});

it("refuses files whose real sizes together go over the request limit, though each one reported less", async () => {
	const user = newUserId();
	const pdf = (id: string) => textUpdate(user, undefined, { extra: { document: { file_id: id, file_name: `${id}.pdf`, file_size: 10 } } });
	fakes.addFile("a", new Uint8Array(8 * 1024 * 1024));
	fakes.addFile("b", new Uint8Array(8 * 1024 * 1024));
	const logs: string[] = [];
	const log = vi.spyOn(console, "log").mockImplementation((line: string) => void logs.push(line));
	try {
		await inBot(user, (bot) => handleUpdate(bot, pdf("a"), [pdf("b").message as TgMessage]));
	} finally {
		log.mockRestore();
	}
	expect(lastText()).toBe(t("tr", "files_too_big_total", { mb: 14 }));
	expect(fakes.gemini()).toEqual([]);
	expect(logs).toContain(JSON.stringify({ event: "download_failed", reason: "total too big" }));
	expect(logs.join("\n")).not.toContain("a.pdf");
});

it("tells the user when a file cannot be downloaded", async () => {
	const user = newUserId();
	await send(user, undefined, { extra: { document: { file_id: "gone", file_name: "a.pdf", file_size: 10 } } });
	expect(lastText()).toBe(t("tr", "file_download_failed"));
	expect(fakes.gemini()).toEqual([]);
});

it("keeps only the last three files and names the older ones", async () => {
	const user = newUserId();
	for (const id of ["f1", "f2", "f3", "f4"]) {
		fakes.addFile(id, new TextEncoder().encode(id));
		await send(user, undefined, { extra: { document: { file_id: id, file_name: `${id}.txt`, mime_type: "text/plain" } } });
	}
	const input = fakes.gemini()[3].input;
	expect(input[0].content).toBe('[Earlier file "f1.txt" is no longer attached.]');
	expect(fakes.downloads().slice(-3)).toEqual(["f4", "f3", "f2"]);
});

it("transcribes a voice message, shows the transcript and answers it", async () => {
	const user = newUserId();
	fakes.addFile("v1", new Uint8Array([7]));
	fakes.queueGemini(geminiText("Yarın hava nasıl?"), geminiText("Güneşli."));
	await send(user, undefined, { extra: { voice: { file_id: "v1", duration: 2, mime_type: "audio/ogg" } } });
	expect(fakes.telegram("sendMessage")[0]?.text).toBe("🎤 Yarın hava nasıl?");
	expect(fakes.gemini()[0].input[0].content[1]).toEqual({ type: "audio", data: "Bw==", mime_type: "audio/ogg" });
	expect(fakes.gemini()[1].input.at(-1)).toEqual({ type: "user_input", content: "Yarın hava nasıl?" });
	expect(fakes.telegram("sendRichMessage")[0]?.rich_message.markdown).toBe("Güneşli.");
});

it("explains that voice needs a Gemini key", async () => {
	const user = newUserId();
	await inBot(
		user,
		(bot) => handleUpdate(bot, textUpdate(user, undefined, { extra: { voice: { file_id: "v", duration: 1 } } })),
		{ GEMINI_API_KEY: "" },
	);
	expect(lastText()).toBe(t("tr", "voice_needs_gemini"));
	expect(fakes.downloads()).toEqual([]);
});

it("searches the internet unless WEB_SEARCH is off, and lists the sources under the answer", async () => {
	const user = newUserId();
	fakes.queueGemini(
		reply(200, {
			steps: [
				{
					type: "model_output",
					content: [{ type: "text", text: "Yağmurlu.", annotations: [{ type: "url_citation", url: "https://hava.example", title: "Hava [canlı]" }] }],
				},
			],
		}),
	);
	await ask(user, "İstanbul'da hava?");
	expect(fakes.gemini()[0].tools).toEqual([{ type: "google_search" }]);
	expect(fakes.telegram("sendRichMessage")[0]?.rich_message.markdown).toBe(
		"Yağmurlu.\n\n**Kaynaklar**\n1. [Hava canlı](https://hava.example/)",
	);
	await inBot(user, async (bot) => expect(bot.store.recentMessages(0, 10).at(-1)?.text).toBe("Yağmurlu."));

	await ask(user, "Ya yarın?", { WEB_SEARCH: "off" });
	expect(fakes.gemini()[1].tools).toBeUndefined();
});

it("lists only http(s) sources and keeps their Markdown links intact", () => {
	expect(
		withSources(
			"Cevap.",
			[
				{ title: "Bad", url: "javascript:alert(1)" },
				{ title: "A *b* [c]", url: "https://x.example/a (b)" },
			],
			"en",
		),
	).toBe("Cevap.\n\n**Sources**\n1. [A b c](https://x.example/a%20%28b%29)");
	expect(withSources("Cevap.", [{ title: "x", url: "ftp://x" }], "tr")).toBe("Cevap.");
});
