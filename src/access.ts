import { parseCommand, quietly } from "./commands";
import type { Env } from "./env";
import { langFor, t } from "./i18n";
import type { AccessStatus, Registry } from "./registry";
import { callTelegram, displayName, sendText, targetOf, type TgCallbackQuery, type TgUpdate, type TgUser } from "./telegram";

const USERS_COMMANDS = new Set(["izinliler", "users"]);

function isAccessButton(data: string | undefined): boolean {
	return data !== undefined && (data.startsWith("acc:") || data.startsWith("usr:"));
}

/**
 * Everything about who may use the bot: claiming ownership, asking for access, the owner's
 * allow / deny / remove buttons and the /izinliler list. Returns true if the update was dealt
 * with here; false means "an allowed person's ordinary update — hand it to their UserBot".
 */
export async function handleAccess(
	env: Env,
	registry: DurableObjectStub<Registry>,
	update: TgUpdate,
	from: TgUser,
	status: AccessStatus,
): Promise<boolean> {
	const token = env.TELEGRAM_BOT_TOKEN;
	const lang = langFor(from.language_code);
	const message = update.message;
	const callback = update.callback_query;
	const command = message?.text ? parseCommand(message.text) : null;
	const asksForUsers = command !== null && USERS_COMMANDS.has(command.name);

	if (status === "owner" || status === "allowed") {
		if (callback && isAccessButton(callback.data)) {
			if (status === "owner") await ownerButton(env, registry, callback);
			else await answer(token, callback, t(lang, "only_owner"));
			return true;
		}
		if (message && asksForUsers) {
			if (status === "owner") await sendUserList(env, registry, update);
			else await sendText(token, targetOf(message), t(lang, "only_owner"));
			return true;
		}
		return false;
	}

	// From here on the sender may not use the bot; nothing below reaches a model.
	if (callback) {
		await answer(token, callback, "");
		return true;
	}
	if (!message) return true;
	const target = targetOf(message);

	if (status === "unclaimed") {
		if (command?.name !== "start" || command.args === "") {
			await sendText(token, target, t(lang, "not_setup"));
			return true;
		}
		const result = await registry.claimOwner({ userId: from.id, name: displayName(from), lang }, command.args);
		// The message holds the password: take it out of the chat whatever the outcome.
		await quietly(callTelegram(token, "deleteMessage", { chat_id: message.chat.id, message_id: message.message_id }));
		const key = result === "claimed" ? "owner_claimed" : result === "locked" ? "password_locked" : "password_wrong";
		await sendText(token, target, t(lang, key));
		return true;
	}

	if (status === "denied") return true;

	if (status === "pending") {
		await sendText(token, target, t(lang, "access_pending"));
		return true;
	}

	const name = displayName(from);
	const request = await registry.requestAccess({ userId: from.id, name, lang });
	await sendText(token, target, t(lang, request.created ? "access_requested" : "access_pending"));
	if (request.created && request.owner) {
		const owner = request.owner;
		await quietly(
			sendText(token, { chatId: owner.userId, threadId: 0 }, t(owner.lang, "owner_request", { name }), [
				[
					{ text: t(owner.lang, "btn_allow"), callback_data: `acc:allow:${from.id}` },
					{ text: t(owner.lang, "btn_deny"), callback_data: `acc:deny:${from.id}` },
				],
			]),
		);
	}
	return true;
}

async function answer(token: string, callback: TgCallbackQuery, text: string): Promise<void> {
	await quietly(callTelegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text }));
}

/** "acc:allow:<id>", "acc:deny:<id>" and "usr:rm:<id>", pressed by the owner. */
async function ownerButton(env: Env, registry: DurableObjectStub<Registry>, callback: TgCallbackQuery): Promise<void> {
	const token = env.TELEGRAM_BOT_TOKEN;
	const lang = langFor(callback.from.language_code);
	const [group, action, id] = (callback.data ?? "").split(":");
	const userId = Number(id);
	let outcome: string | null = null;

	if (group === "acc" && (action === "allow" || action === "deny") && Number.isSafeInteger(userId)) {
		const allow = action === "allow";
		const person = await registry.decide(userId, allow);
		if (person) {
			outcome = t(lang, allow ? "owner_allowed" : "owner_denied", { name: person.name });
			await quietly(
				sendText(token, { chatId: person.userId, threadId: 0 }, t(person.lang, allow ? "access_granted" : "access_denied")),
			);
		}
	} else if (group === "usr" && action === "rm" && Number.isSafeInteger(userId)) {
		const person = await registry.remove(userId);
		if (person) outcome = t(lang, "user_removed", { name: person.name });
	}

	await answer(token, callback, "");
	if (outcome !== null && callback.message) {
		await quietly(
			callTelegram(token, "editMessageText", {
				chat_id: callback.message.chat.id,
				message_id: callback.message.message_id,
				text: outcome,
			}),
		);
	}
}

async function sendUserList(env: Env, registry: DurableObjectStub<Registry>, update: TgUpdate): Promise<void> {
	const message = update.message;
	if (!message) return;
	const lang = langFor(message.from?.language_code);
	const people = await registry.listAllowed();
	if (people.length === 0) {
		await sendText(env.TELEGRAM_BOT_TOKEN, targetOf(message), t(lang, "users_empty"));
		return;
	}
	await sendText(
		env.TELEGRAM_BOT_TOKEN,
		targetOf(message),
		t(lang, "users_header"),
		people.map((person) => [{ text: `✕ ${person.name}`, callback_data: `usr:rm:${person.userId}` }]),
	);
}
