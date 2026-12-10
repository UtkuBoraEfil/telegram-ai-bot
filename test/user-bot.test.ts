import { runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { t } from "../src/i18n";
import { drain, geminiText, inBot, installFakes, newUserId, testEnv, textUpdate, type Fakes } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const botOf = (userId: number) => testEnv.USER_BOT.getByName(String(userId));

it("answers a queued question from the alarm and empties the inbox", async () => {
	const user = newUserId();
	fakes.queueGemini(geminiText("Selam!"));
	await botOf(user).enqueue(textUpdate(user, "Merhaba"));
	await drain(user);

	expect(fakes.telegram("sendRichMessage")).toEqual([{ chat_id: user, rich_message: { markdown: "Selam!" } }]);
	await inBot(user, async (bot) => expect(bot.store.nextJob()).toBeNull());
});

it("handles the same update only once, even if Telegram delivers it again after the answer", async () => {
	const user = newUserId();
	const update = textUpdate(user, "Merhaba");
	await botOf(user).enqueue(update);
	await botOf(user).enqueue(update);
	await drain(user);
	await botOf(user).enqueue(update);
	await drain(user);
	expect(fakes.gemini()).toHaveLength(1);
});

it("handles updates in update_id order, one after the other", async () => {
	const user = newUserId();
	// Queued straight into storage so that no alarm starts before both are in.
	await runInDurableObject(botOf(user), async (_instance, state) => {
		for (const update of [textUpdate(user, "ikinci", { updateId: 9002 }), textUpdate(user, "birinci", { updateId: 9001 })]) {
			state.storage.sql.exec(
				"INSERT INTO inbox (update_id, payload, received_at) VALUES (?, ?, 0)",
				update.update_id,
				JSON.stringify(update),
			);
		}
		await state.storage.setAlarm(Date.now());
	});
	await drain(user);

	expect(fakes.gemini().map((body) => body.input.at(-1).content)).toEqual(["birinci", "ikinci"]);
	// The second question already carries the first turn as history.
	expect(fakes.gemini()[1].input).toHaveLength(3);
});

it("retries a failing update once, then drops it and tells the user", async () => {
	const user = newUserId();
	fakes.breakTelegram(2);
	await botOf(user).enqueue(textUpdate(user, "/yardim"));
	await drain(user);

	// Two failed attempts to send the help text, then the failure notice.
	expect(fakes.telegram("sendMessage").map((body) => body.text)).toEqual([
		t("tr", "help"),
		t("tr", "help"),
		t("tr", "job_failed"),
	]);
	await inBot(user, async (bot) => expect(bot.store.nextJob()).toBeNull());
});

it("recovers when only the first attempt fails", async () => {
	const user = newUserId();
	fakes.breakTelegram(1);
	await botOf(user).enqueue(textUpdate(user, "/help", { lang: "en" }));
	await drain(user);
	expect(fakes.telegram("sendMessage").map((body) => body.text)).toEqual([t("en", "help"), t("en", "help")]);
});
