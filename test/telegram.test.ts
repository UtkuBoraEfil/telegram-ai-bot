import { beforeEach, expect, it } from "vitest";
import {
	callTelegram,
	displayName,
	safeDescription,
	secretMatches,
	sendAnswer,
	sendText,
	splitText,
	targetOf,
	TelegramError,
	webhookSecret,
} from "../src/telegram";
import { installFakes, type Fakes } from "./fakes";

const TOKEN = "123456:TEST";
let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

it("posts JSON to the bot's method URL and returns the result", async () => {
	const result = await callTelegram<{ username: string }>(TOKEN, "getMe");
	expect(result.username).toBe("test_bot");
	expect(fakes.calls[0]?.url).toBe("https://api.telegram.org/bot123456:TEST/getMe");
});

it("throws TelegramError when Telegram answers ok: false", async () => {
	fakes.failTelegram("sendMessage");
	const error: unknown = await callTelegram(TOKEN, "sendMessage", { chat_id: 1, text: "x" }).catch((caught) => caught);
	expect(error).toBeInstanceOf(TelegramError);
	expect((error as TelegramError).description).toBe("sendMessage rejected");
});

it("addresses a topic only when the message is in one", () => {
	const chat = { id: 5, type: "private" };
	expect(targetOf({ message_id: 1, chat })).toEqual({ chatId: 5, threadId: 0 });
	expect(targetOf({ message_id: 1, chat, message_thread_id: 9 })).toEqual({ chatId: 5, threadId: 9 });
});

it("builds a display name from what Telegram provides", () => {
	expect(displayName({ id: 7, first_name: "Ada", last_name: "Lovelace", username: "ada" })).toBe("Ada Lovelace (@ada)");
	expect(displayName({ id: 7, first_name: "Ada" })).toBe("Ada");
	expect(displayName({ id: 7 })).toBe("7");
});

it("splits long text at paragraph breaks, then anywhere", () => {
	expect(splitText("short", 10)).toEqual(["short"]);
	expect(splitText("", 10)).toEqual([]);
	expect(splitText(`${"a".repeat(8)}\n\n${"b".repeat(8)}`, 10)).toEqual(["a".repeat(8), "b".repeat(8)]);
	expect(splitText("x".repeat(25), 10)).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
});

it("sends plain text in 4096-character parts with the keyboard on the last", async () => {
	const keyboard = [[{ text: "Tamam", callback_data: "ok" }]];
	await sendText(TOKEN, { chatId: 5, threadId: 9 }, "x".repeat(5000), keyboard);
	const sent = fakes.telegram("sendMessage");
	expect(sent).toHaveLength(2);
	expect(sent[0]).toEqual({ chat_id: 5, message_thread_id: 9, text: "x".repeat(4096) });
	expect(sent[1]).toEqual({ chat_id: 5, message_thread_id: 9, text: "x".repeat(904), reply_markup: { inline_keyboard: keyboard } });
});

it("sends an answer as a rich Markdown message", async () => {
	await sendAnswer(TOKEN, { chatId: 5, threadId: 0 }, "# Başlık");
	expect(fakes.telegram()).toEqual([{ chat_id: 5, rich_message: { markdown: "# Başlık" } }]);
	expect(fakes.telegramMethods()).toEqual(["sendRichMessage"]);
});

it("splits an answer longer than 32,768 characters into several rich messages", async () => {
	const long = `${"a".repeat(30000)}\n\n${"b".repeat(30000)}`;
	await sendAnswer(TOKEN, { chatId: 5, threadId: 0 }, long);
	const sent = fakes.telegram("sendRichMessage");
	expect(sent.map((body) => body.rich_message.markdown.length)).toEqual([30000, 30000]);
});

it("falls back to plain text when Telegram rejects the rich message", async () => {
	fakes.failTelegram("sendRichMessage");
	await sendAnswer(TOKEN, { chatId: 5, threadId: 0 }, "y".repeat(5000));
	expect(fakes.telegramMethods()).toEqual(["sendRichMessage", "sendMessage", "sendMessage"]);
	expect(fakes.telegram("sendMessage")[0].text).toBe("y".repeat(4096));
});

it("derives a stable 64-character hex webhook secret from the token", async () => {
	const secret = await webhookSecret(TOKEN);
	expect(secret).toMatch(/^[0-9a-f]{64}$/);
	expect(await webhookSecret(TOKEN)).toBe(secret);
	expect(await webhookSecret("other")).not.toBe(secret);
});

it("keeps message content out of logged Telegram errors", () => {
	expect(safeDescription("Bad Request: can't parse entities: unclosed tag at byte offset 12")).toBe(
		"Bad Request: can",
	);
	expect(safeDescription('Bad Request: text "gizli mesaj" is too long')).toBe("Bad Request: text ");
	expect(safeDescription("x".repeat(300))).toHaveLength(120);
});

it("compares secrets", async () => {
	expect(await secretMatches("abc", "abc")).toBe(true);
	expect(await secretMatches("abc", "abd")).toBe(false);
	expect(await secretMatches("", "abc")).toBe(false);
});
