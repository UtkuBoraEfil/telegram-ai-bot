import { runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { handleWebhook } from "../src/gate";
import { t } from "../src/i18n";
import { REGISTRY_NAME } from "../src/registry";
import type { TgUpdate } from "../src/telegram";
import {
	buttonUpdate,
	drain,
	installFakes,
	newUserId,
	testEnv,
	textUpdate,
	webhookRequest,
	type Fakes,
} from "./helpers";

const PASSWORD = "kurulum-sifresi";
const registry = () => testEnv.REGISTRY.getByName(REGISTRY_NAME);

let fakes: Fakes;
beforeEach(async () => {
	fakes = installFakes();
	// The gate always talks to the one real Registry, so wipe it before each test.
	await runInDurableObject(registry(), async (_instance, state) => {
		state.storage.sql.exec("DELETE FROM state");
		state.storage.sql.exec("DELETE FROM users");
	});
});

/** Delivers an update to the gate the way Telegram does. */
async function deliver(update: TgUpdate, secret?: string): Promise<Response> {
	return handleWebhook(await webhookRequest(update, secret), testEnv);
}

/** Makes `ownerId` the owner and starts each test with a clean record of calls. */
async function claim(ownerId: number, lang = "tr"): Promise<void> {
	await deliver(textUpdate(ownerId, `/start ${PASSWORD}`, { lang }));
	fakes.calls.length = 0;
}

const texts = () => fakes.telegram("sendMessage").map((body) => body.text);

it("rejects a request without the right secret", async () => {
	const user = newUserId();
	const response = await deliver(textUpdate(user, "Merhaba"), "wrong-secret");
	expect(response.status).toBe(403);
	expect(fakes.calls).toEqual([]);
});

it("ignores updates that are not from a private chat", async () => {
	const owner = newUserId();
	await claim(owner);
	const response = await deliver(textUpdate(owner, "Merhaba", { chatType: "supergroup" }));
	expect(response.status).toBe(200);
	await drain(owner);
	expect(fakes.calls).toEqual([]);
});

it("tells everyone the bot is not set up while there is no owner", async () => {
	const user = newUserId();
	expect((await deliver(textUpdate(user, "Merhaba"))).status).toBe(200);
	await deliver(textUpdate(user, "/start", { lang: "en" }));
	expect(texts()).toEqual([t("tr", "not_setup"), t("en", "not_setup")]);
});

it("makes the first person with the setup password the owner and deletes that message", async () => {
	const owner = newUserId();
	const update = textUpdate(owner, `/start ${PASSWORD}`);
	await deliver(update);

	expect(fakes.telegram("deleteMessage")).toEqual([{ chat_id: owner, message_id: update.message?.message_id }]);
	expect(texts()).toEqual([t("tr", "owner_claimed")]);
	expect(await registry().statusOf(owner)).toBe("owner");
});

it("refuses a wrong setup password and still deletes the message", async () => {
	const user = newUserId();
	await deliver(textUpdate(user, "/start tahmin", { lang: "en" }));
	expect(fakes.telegram("deleteMessage")).toHaveLength(1);
	expect(texts()).toEqual([t("en", "password_wrong")]);
	expect(await registry().statusOf(user)).toBe("unclaimed");
});

it("turns a stranger's first message into an access request for the owner", async () => {
	const owner = newUserId();
	const stranger = newUserId();
	await claim(owner, "en");

	await deliver(textUpdate(stranger, "Merhaba"));
	const sent = fakes.telegram("sendMessage");
	expect(sent[0]).toEqual({ chat_id: stranger, text: t("tr", "access_requested") });
	expect(sent[1]).toEqual({
		chat_id: owner,
		text: t("en", "owner_request", { name: `Deniz (@u${stranger})` }),
		reply_markup: {
			inline_keyboard: [
				[
					{ text: t("en", "btn_allow"), callback_data: `acc:allow:${stranger}` },
					{ text: t("en", "btn_deny"), callback_data: `acc:deny:${stranger}` },
				],
			],
		},
	});
	expect(fakes.gemini()).toEqual([]);
});

it("does not notify the owner again while a request is pending", async () => {
	const owner = newUserId();
	const stranger = newUserId();
	await claim(owner);
	await deliver(textUpdate(stranger, "Merhaba"));
	await deliver(textUpdate(stranger, "Orada mısın?"));

	expect(fakes.telegram("sendMessage").filter((body) => body.chat_id === owner)).toHaveLength(1);
	expect(texts().at(-1)).toBe(t("tr", "access_pending"));
});

it("lets an approved person in and tells them so", async () => {
	const owner = newUserId();
	const friend = newUserId();
	await claim(owner);
	await deliver(textUpdate(friend, "Merhaba", { lang: "en" }));
	fakes.calls.length = 0;

	await deliver(buttonUpdate(owner, `acc:allow:${friend}`));
	expect(fakes.telegram("sendMessage")).toEqual([{ chat_id: friend, text: t("en", "access_granted") }]);
	expect(fakes.telegram("editMessageText")[0]).toEqual({
		chat_id: owner,
		message_id: 900,
		text: t("tr", "owner_allowed", { name: `Deniz (@u${friend})` }),
	});

	await deliver(textUpdate(friend, "Şimdi bir soru"));
	await drain(friend);
	expect(fakes.gemini()).toHaveLength(1);
	expect(fakes.telegram("sendRichMessage")[0].chat_id).toBe(friend);
});

it("stays silent towards a denied person", async () => {
	const owner = newUserId();
	const stranger = newUserId();
	await claim(owner);
	await deliver(textUpdate(stranger, "Merhaba"));
	await deliver(buttonUpdate(owner, `acc:deny:${stranger}`));
	expect(texts().at(-1)).toBe(t("tr", "access_denied"));
	fakes.calls.length = 0;

	await deliver(textUpdate(stranger, "Lütfen"));
	expect(fakes.calls).toEqual([]);
});

it("does not let anyone but the owner press the access buttons", async () => {
	const owner = newUserId();
	const friend = newUserId();
	const stranger = newUserId();
	await claim(owner);
	await deliver(textUpdate(friend, "Merhaba"));
	await deliver(buttonUpdate(owner, `acc:allow:${friend}`));
	await deliver(textUpdate(stranger, "Merhaba"));
	fakes.calls.length = 0;

	await deliver(buttonUpdate(friend, `acc:allow:${stranger}`));
	expect(fakes.telegram("answerCallbackQuery")[0].text).toBe(t("tr", "only_owner"));
	await deliver(buttonUpdate(stranger, `acc:allow:${stranger}`));
	expect(await registry().statusOf(stranger)).toBe("pending");
});

it("shows the owner the allowed people and removes one on request", async () => {
	const owner = newUserId();
	const friend = newUserId();
	await claim(owner);
	await deliver(textUpdate(owner, "/izinliler"));
	expect(texts()).toEqual([t("tr", "users_empty")]);

	await deliver(textUpdate(friend, "Merhaba"));
	await deliver(buttonUpdate(owner, `acc:allow:${friend}`));
	fakes.calls.length = 0;

	await deliver(textUpdate(owner, "/users", { lang: "en" }));
	expect(fakes.telegram("sendMessage")[0]).toEqual({
		chat_id: owner,
		text: t("en", "users_header"),
		reply_markup: { inline_keyboard: [[{ text: `✕ Deniz (@u${friend})`, callback_data: `usr:rm:${friend}` }]] },
	});

	await deliver(buttonUpdate(owner, `usr:rm:${friend}`));
	expect(fakes.telegram("editMessageText").at(-1)?.text).toBe(t("tr", "user_removed", { name: `Deniz (@u${friend})` }));
	expect(await registry().statusOf(friend)).toBe("unknown");

	// A removed person is a stranger again and has to ask once more.
	await deliver(textUpdate(friend, "/izinliler"));
	expect(texts()).toContain(t("tr", "access_requested"));
});

it("keeps the list of people to the owner", async () => {
	const owner = newUserId();
	const friend = newUserId();
	await claim(owner);
	await deliver(textUpdate(friend, "Merhaba"));
	await deliver(buttonUpdate(owner, `acc:allow:${friend}`));
	fakes.calls.length = 0;

	await deliver(textUpdate(friend, "/users", { lang: "en" }));
	expect(texts()).toEqual([t("en", "only_owner")]);
});

it("hands the owner's ordinary messages and buttons to their UserBot", async () => {
	const owner = newUserId();
	await claim(owner);
	await deliver(textUpdate(owner, "Merhaba", { threadId: 0 }));
	await deliver(buttonUpdate(owner, "mdl:claude-opus-5-5"));
	await drain(owner);

	expect(fakes.gemini()).toHaveLength(1);
	expect(fakes.telegram("editMessageText")[0].text).toBe(t("tr", "model_set", { model: "Claude Opus" }));
});
