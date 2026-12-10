import { beforeEach, expect, it } from "vitest";
import { handleUpdate, parseCommand } from "../src/commands";
import { t } from "../src/i18n";
import { buttonUpdate, inBot, installFakes, newUserId, NOW, textUpdate, type Fakes, type UpdateOptions } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

async function send(userId: number, text: string | undefined, options: UpdateOptions = {}) {
	await inBot(userId, (bot) => handleUpdate(bot, textUpdate(userId, text, options)));
}

async function press(userId: number, data: string, options: UpdateOptions = {}) {
	await inBot(userId, (bot) => handleUpdate(bot, buttonUpdate(userId, data, options)));
}

const lastText = () => fakes.telegram("sendMessage").at(-1)?.text;

it("parses commands", () => {
	expect(parseCommand("/model")).toEqual({ name: "model", args: "" });
	expect(parseCommand("/Talimat  kısa yaz\nlütfen ")).toEqual({ name: "talimat", args: "kısa yaz\nlütfen" });
	expect(parseCommand("/help@my_bot")).toEqual({ name: "help", args: "" });
	expect(parseCommand("merhaba /model")).toBeNull();
	expect(parseCommand("/")).toBeNull();
});

it("shows help for /start, /yardim and /help in the user's language", async () => {
	const user = newUserId();
	await send(user, "/start");
	expect(lastText()).toBe(t("tr", "help"));
	await send(user, "/yardim", { lang: "en" });
	expect(lastText()).toBe(t("en", "help"));
	await send(user, "/help");
	expect(lastText()).toBe(t("tr", "help"));
	expect(fakes.gemini()).toEqual([]);
});

it("answers unknown commands and non-text messages without calling a model", async () => {
	const user = newUserId();
	await send(user, "/nedir");
	expect(lastText()).toBe(t("tr", "unknown_command"));
	await send(user, undefined, { lang: "en", extra: { sticker: { file_id: "s" } } });
	expect(lastText()).toBe(t("en", "unsupported_message"));
	await send(user, undefined, { extra: { document: { file_id: "x", file_name: "tablo.xlsx" } } });
	expect(lastText()).toBe(t("tr", "unsupported_message"));
	await send(user, undefined, { extra: { document: { file_id: "b", file_name: "kitap.pdf", file_size: 50_000_000 } } });
	expect(lastText()).toBe(t("tr", "file_too_big", { mb: 10 }));
	expect(fakes.gemini()).toEqual([]);
});

it("ignores service messages such as a newly created topic", async () => {
	const user = newUserId();
	await send(user, undefined, { threadId: 7, extra: { forum_topic_created: { name: "New chat", icon_color: 0 } } });
	await send(user, undefined, { threadId: 7, extra: { forum_topic_edited: { name: "Başlık" } } });
	await send(user, undefined);
	expect(fakes.calls).toEqual([]);
});

it("passes ordinary text on to the chat", async () => {
	const user = newUserId();
	await send(user, "Merhaba");
	expect(fakes.gemini()).toHaveLength(1);
	expect(fakes.telegram("sendRichMessage")).toHaveLength(1);
});

it("lists the available models as buttons, marking the current one", async () => {
	const user = newUserId();
	await send(user, "/model", { threadId: 7 });
	const sent = fakes.telegram("sendMessage")[0];
	expect(sent.message_thread_id).toBe(7);
	expect(sent.text).toBe(t("tr", "model_pick", { model: "Gemini Flash-Lite" }));
	expect(sent.reply_markup.inline_keyboard).toEqual([
		[{ text: "✓ Gemini Flash-Lite", callback_data: "mdl:gemini-3.5-flash-lite" }],
		[{ text: "Gemini Hydrogen", callback_data: "mdl:gemini-4-hydrogen" }],
		[{ text: "Claude Haiku", callback_data: "mdl:claude-haiku-5-5" }],
		[{ text: "Claude Opus", callback_data: "mdl:claude-opus-5-5" }],
	]);
});

it("saves a chosen model for the topic and as the default for new topics", async () => {
	const user = newUserId();
	await press(user, "mdl:claude-opus-5-5", { threadId: 7, lang: "en" });

	expect(fakes.telegram("answerCallbackQuery")).toHaveLength(1);
	expect(fakes.telegram("editMessageText")[0]).toEqual({
		chat_id: user,
		message_id: 900,
		text: t("en", "model_set", { model: "Claude Opus" }),
	});
	await inBot(user, async (bot) => {
		expect(bot.store.getConversation(7)?.modelId).toBe("claude-opus-5-5");
		expect(bot.store.getConversation(8)).toBeNull();
		expect(bot.store.getSetting("default_model")).toBe("claude-opus-5-5");
	});
});

it("refuses a model button that is no longer on offer", async () => {
	const user = newUserId();
	await press(user, "mdl:retired-model");
	expect(fakes.telegram("answerCallbackQuery")[0].text).toBe(t("tr", "model_unavailable"));
	expect(fakes.telegram("editMessageText")).toEqual([]);
});

it("shows, saves and clears the personal instruction in both languages", async () => {
	const user = newUserId();
	await send(user, "/talimat");
	expect(lastText()).toBe(t("tr", "instruction_empty"));

	await send(user, "/talimat Bana kısa cevap ver");
	expect(lastText()).toBe(t("tr", "instruction_saved"));
	await send(user, "/instructions", { lang: "en" });
	expect(lastText()).toBe(t("en", "instruction_show", { text: "Bana kısa cevap ver" }));

	await send(user, `/talimat ${"x".repeat(2001)}`);
	expect(lastText()).toBe(t("tr", "instruction_too_long", { max: 2000 }));

	await send(user, "/instructions clear", { lang: "en" });
	expect(lastText()).toBe(t("en", "instruction_cleared"));
	await send(user, "/talimat Yeni");
	await send(user, "/talimat sil");
	await inBot(user, async (bot) => expect(bot.store.getSetting("instruction")).toBeNull());
});

it("deletes only the current topic with /sil and /delete", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => {
		for (const thread of [7, 8, 9]) {
			bot.store.saveConversation(thread, "gemini-3.5-flash-lite", NOW);
			bot.store.addMessage(thread, "user", "soru", NOW);
		}
	});
	await send(user, "/sil", { threadId: 7 });
	expect(lastText()).toBe(t("tr", "deleted_thread"));
	await send(user, "/delete", { threadId: 8, lang: "en" });
	expect(lastText()).toBe(t("en", "deleted_thread"));

	await inBot(user, async (bot) => {
		expect(bot.store.recentMessages(7, 10)).toEqual([]);
		expect(bot.store.recentMessages(8, 10)).toEqual([]);
		expect(bot.store.recentMessages(9, 10)).toHaveLength(1);
	});
});

it("asks before deleting everything, then deletes or cancels", async () => {
	const user = newUserId();
	await inBot(user, async (bot) => bot.store.addMessage(0, "user", "soru", NOW));

	await send(user, "/hepsinisil");
	const question = fakes.telegram("sendMessage")[0];
	expect(question.text).toBe(t("tr", "delete_all_confirm"));
	expect(question.reply_markup.inline_keyboard).toEqual([
		[
			{ text: t("tr", "btn_yes_delete"), callback_data: "del:yes" },
			{ text: t("tr", "btn_cancel"), callback_data: "del:no" },
		],
	]);

	await press(user, "del:no");
	expect(fakes.telegram("editMessageText").at(-1)?.text).toBe(t("tr", "delete_all_cancelled"));
	await inBot(user, async (bot) => expect(bot.store.recentMessages(0, 10)).toHaveLength(1));

	await send(user, "/deleteall", { lang: "en" });
	await press(user, "del:yes", { lang: "en" });
	expect(fakes.telegram("editMessageText").at(-1)?.text).toBe(t("en", "delete_all_done"));
	await inBot(user, async (bot) => expect(bot.store.recentMessages(0, 10)).toEqual([]));
});
