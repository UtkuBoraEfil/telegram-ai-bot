import { beforeEach, expect, it } from "vitest";
import { handleChat, systemPrompt, utcDay } from "../src/chat";
import type { Env } from "../src/env";
import { t } from "../src/i18n";
import {
	claudeError,
	claudeText,
	geminiText,
	inBot,
	installFakes,
	newUserId,
	NOW,
	reply,
	textUpdate,
	type Fakes,
	type Reply,
} from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

/** Sends one question through handleChat and returns the user id used. */
async function ask(userId: number, text: string, threadId = 0, env: Partial<Env> = {}, lang: "tr" | "en" = "tr") {
	const message = textUpdate(userId, text, { threadId }).message;
	if (!message) throw new Error("no message");
	await inBot(userId, (bot) => handleChat(bot, message, lang, { text, files: [] }), env);
}

it("builds the system prompt from the date and the personal instruction", () => {
	expect(utcDay(NOW)).toBe("2026-12-10");
	expect(systemPrompt(NOW, null)).toContain("Today's date is 2026-12-10.");
	expect(systemPrompt(NOW, null)).not.toContain("standing instructions");
	expect(systemPrompt(NOW, "Kısa yaz.")).toContain("The user's standing instructions:\nKısa yaz.");
});

it("answers a question with the first available model and stores the turn", async () => {
	const user = newUserId();
	fakes.queueGemini(geminiText("Merhaba Deniz!"));
	await ask(user, "Merhaba");

	expect(fakes.gemini()[0]).toMatchObject({
		model: "gemini-3.5-flash-lite",
		store: false,
		generation_config: { thinking_level: "low" },
		input: [{ type: "user_input", content: "Merhaba" }],
	});
	expect(fakes.telegramMethods()).toEqual(["sendChatAction", "sendMessageDraft", "sendRichMessage"]);
	expect(fakes.telegram("sendRichMessage")[0]).toEqual({ chat_id: user, rich_message: { markdown: "Merhaba Deniz!" } });

	await inBot(user, async (bot) => {
		expect(bot.store.recentMessages(0, 10)).toEqual([
			{ role: "user", text: "Merhaba" },
			{ role: "assistant", text: "Merhaba Deniz!" },
		]);
		expect(bot.store.usageOn("2026-12-10")).toBe(1);
		expect(bot.store.getConversation(0)?.modelId).toBe("gemini-3.5-flash-lite");
	});
});

it("sends earlier turns of the same topic, and only of that topic", async () => {
	const user = newUserId();
	fakes.queueGemini(geminiText("Bir"), geminiText("Başlık"), geminiText("Öbür"), geminiText("Başlık"), geminiText("İki"));
	await ask(user, "ilk soru", 7);
	await ask(user, "başka konu", 8);
	await ask(user, "ikinci soru", 7);

	const requests = fakes.gemini().filter((body) => !body.system_instruction.startsWith("Write a title"));
	expect(requests[2].input).toEqual([
		{ type: "user_input", content: "ilk soru" },
		{ type: "model_output", content: [{ type: "text", text: "Bir" }] },
		{ type: "user_input", content: "ikinci soru" },
	]);
	expect(fakes.telegram("sendRichMessage")[2]).toMatchObject({ chat_id: user, message_thread_id: 7 });
});

it("sends at most HISTORY_MAX_MESSAGES messages, starting with a user message", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => {
		for (let turn = 1; turn <= 4; turn++) {
			bot.store.addMessage(0, "user", `soru ${turn}`, NOW);
			bot.store.addMessage(0, "assistant", `cevap ${turn}`, NOW);
		}
	});
	await ask(user, "yeni soru", 0, { HISTORY_MAX_MESSAGES: "4" });

	// Limit 4 = 3 stored messages + the new one; the leading "cevap 3" is dropped so a user message comes first.
	expect(fakes.gemini()[0].input).toEqual([
		{ type: "user_input", content: "soru 4" },
		{ type: "model_output", content: [{ type: "text", text: "cevap 4" }] },
		{ type: "user_input", content: "yeni soru" },
	]);
});

it("adds the personal instruction to the system prompt", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.setSetting("instruction", "Bana kısa cevap ver."));
	await ask(user, "selam");
	expect(fakes.gemini()[0].system_instruction).toContain("Bana kısa cevap ver.");
});

it("uses the topic's own model, and Claude's settings for Claude models", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.saveConversation(0, "claude-opus-5-5", NOW));
	fakes.queueClaude(claudeText("Claude cevabı"));
	await ask(user, "selam", 0, { THINKING_EFFORT: "high" });

	expect(fakes.gemini()).toEqual([]);
	expect(fakes.claude()[0]?.body).toMatchObject({
		model: "claude-opus-5-5",
		output_config: { effort: "high" },
		fallbacks: "default",
		messages: [{ role: "user", content: "selam" }],
	});
	expect(fakes.telegram("sendRichMessage")[0].rich_message.markdown).toBe("Claude cevabı");
});

it("starts a new topic with the user's last chosen model", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.setSetting("default_model", "claude-haiku-5-5"));
	await ask(user, "selam", 0);
	expect(fakes.claude()[0]?.body.model).toBe("claude-haiku-5-5");
});

it("falls back and says so when the topic's model is no longer available", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.saveConversation(0, "claude-opus-5-5", NOW));
	await ask(user, "selam", 0, { ANTHROPIC_API_KEY: undefined });

	expect(fakes.telegram("sendMessage")[0].text).toBe(t("tr", "model_fallback", { model: "Gemini Flash-Lite" }));
	expect(fakes.gemini()[0].model).toBe("gemini-3.5-flash-lite");
	await inBot(user, async (bot) => expect(bot.store.getConversation(0)?.modelId).toBe("gemini-3.5-flash-lite"));
});

it("says so when no model is available at all", async () => {
	const user = newUserId();
	await ask(user, "selam", 0, { GEMINI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined }, "en");
	expect(fakes.telegram("sendMessage")[0].text).toBe(t("en", "model_none"));
	expect(fakes.gemini()).toEqual([]);
});

it("stops at the daily limit and counts only answered questions", async () => {
	const user = newUserId();
	await ask(user, "bir", 0, { DAILY_MESSAGE_LIMIT: "1" });
	await ask(user, "iki", 0, { DAILY_MESSAGE_LIMIT: "1" });

	expect(fakes.gemini()).toHaveLength(1);
	expect(fakes.telegram("sendMessage")[0].text).toBe(t("tr", "limit_reached", { limit: 1 }));
});

it("retries a busy provider twice before answering", async () => {
	const user = newUserId();
	const busy = reply(503, { error: { code: "service_unavailable" } });
	fakes.queueGemini(busy, busy, geminiText("Sonunda"));
	await ask(user, "selam");

	expect(fakes.gemini()).toHaveLength(3);
	expect(fakes.telegram("sendRichMessage")[0].rich_message.markdown).toBe("Sonunda");
});

it("gives up after the third busy answer, tells the user and stores nothing", async () => {
	const user = newUserId();
	const busy = reply(503, { error: { code: "service_unavailable" } });
	fakes.queueGemini(busy, busy, busy);
	await ask(user, "selam");

	expect(fakes.gemini()).toHaveLength(3);
	expect(fakes.telegram("sendMessage")[0].text).toBe(t("tr", "err_overloaded"));
	await inBot(user, async (bot) => {
		expect(bot.store.recentMessages(0, 10)).toEqual([]);
		expect(bot.store.usageOn("2026-12-10")).toBe(0);
	});
});

it("retries a rate-limited provider too, then explains", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.saveConversation(0, "claude-haiku-5-5", NOW));
	const limited = claudeError(429, "rate_limit_error");
	fakes.queueClaude(limited, limited, limited);
	await ask(user, "selam");

	expect(fakes.claude()).toHaveLength(3);
	expect(fakes.telegram("sendMessage")[0].text).toBe(t("tr", "err_rate_limited"));
});

it("explains each kind of provider error without retrying it", async () => {
	const cases: [Reply, "err_auth" | "err_no_credit" | "err_bad_request"][] = [
		[claudeError(401, "authentication_error"), "err_auth"],
		[claudeError(402, "billing_error"), "err_no_credit"],
		[claudeError(400, "invalid_request_error"), "err_bad_request"],
	];
	for (const [response, key] of cases) {
		fakes = installFakes();
		const user = newUserId();
		await inBot(user, async (bot) => bot.store.saveConversation(0, "claude-haiku-5-5", NOW));
		fakes.queueClaude(response);
		await ask(user, "selam", 0, {}, "en");
		expect(fakes.claude()).toHaveLength(1);
		expect(fakes.telegram("sendMessage")[0].text).toBe(t("en", key));
	}
});

it("says the model declined instead of sending an empty message", async () => {
	const user = newUserId();
	fakes.queueGemini(reply(200, { status: "incomplete", steps: [] }));
	await ask(user, "selam");
	expect(fakes.telegram("sendMessage")[0].text).toBe(t("tr", "err_refused"));
	expect(fakes.telegram("sendRichMessage")).toEqual([]);
});

it("names a new topic once, with the title model", async () => {
	const user = newUserId();
	fakes.queueGemini(geminiText("Uzun cevap"), geminiText('"Tatil Planı."\n'), geminiText("İkinci cevap"));
	await ask(user, "Tatile nereye gideyim?", 7, { TITLE_MODEL: "gemini-3.5-flash-lite" });
	await ask(user, "Peki ya kışın?", 7);

	expect(fakes.gemini()).toHaveLength(3);
	expect(fakes.gemini()[1].input[0].content).toContain("Tatile nereye gideyim?");
	expect(fakes.telegram("editForumTopic")).toEqual([{ chat_id: user, message_thread_id: 7, name: "Tatil Planı" }]);
	await inBot(user, async (bot) => expect(bot.store.getConversation(7)?.title).toBe("Tatil Planı"));
});

it("does not name the chat when there is no topic, and survives a failing title", async () => {
	const user = newUserId();
	await ask(user, "selam", 0);
	expect(fakes.gemini()).toHaveLength(1);

	fakes.failTelegram("editForumTopic");
	await ask(user, "selam", 9);
	await ask(user, "tekrar", 9);
	expect(fakes.telegram("editForumTopic")).toHaveLength(1);
	expect(fakes.telegram("sendRichMessage")).toHaveLength(3);
});
