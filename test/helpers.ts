import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { BotContext } from "../src/chat";
import type { Env } from "../src/env";
import { UserStore } from "../src/store";
import { webhookSecret, type TgUpdate } from "../src/telegram";
import { NOW, testEnv } from "./fakes";

export * from "./fakes";

// ---- Telegram updates ----

let lastUpdateId = 1;

export interface UpdateOptions {
	threadId?: number;
	lang?: string;
	updateId?: number;
	chatType?: string;
	/** Extra message fields, e.g. `{ photo: [...] }` or a service field like `{ forum_topic_created: {...} }`. */
	extra?: Record<string, unknown>;
}

function sender(userId: number, lang: string | undefined) {
	return { id: userId, first_name: "Deniz", username: `u${userId}`, language_code: lang ?? "tr" };
}

/** A text message. `text: undefined` gives a message without text (like a sticker). */
export function textUpdate(userId: number, text: string | undefined, options: UpdateOptions = {}): TgUpdate {
	return {
		update_id: options.updateId ?? ++lastUpdateId,
		message: {
			message_id: ++lastUpdateId,
			chat: { id: userId, type: options.chatType ?? "private" },
			from: sender(userId, options.lang),
			...(text === undefined ? {} : { text }),
			...(options.threadId ? { message_thread_id: options.threadId } : {}),
			...options.extra,
		},
	};
}

/** A press on an inline button under one of the bot's messages (message id 900). */
export function buttonUpdate(userId: number, data: string, options: UpdateOptions = {}): TgUpdate {
	return {
		update_id: options.updateId ?? ++lastUpdateId,
		callback_query: {
			id: `cb${++lastUpdateId}`,
			from: sender(userId, options.lang),
			data,
			message: {
				message_id: 900,
				chat: { id: userId, type: "private" },
				...(options.threadId ? { message_thread_id: options.threadId } : {}),
			},
		},
	};
}

/** The request Telegram would send to /webhook for this update. */
export async function webhookRequest(update: TgUpdate, secret?: string): Promise<Request> {
	return new Request("https://bot.example/webhook", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"X-Telegram-Bot-Api-Secret-Token": secret ?? (await webhookSecret(testEnv.TELEGRAM_BOT_TOKEN)),
		},
		body: JSON.stringify(update),
	});
}

// ---- Durable Objects ----

/** Runs `work` with a BotContext backed by this user's real UserBot storage, a fixed clock and no waiting. */
export async function inBot<T>(
	userId: number,
	work: (bot: BotContext) => Promise<T>,
	envOverrides: Partial<Env> = {},
): Promise<T> {
	const stub = testEnv.USER_BOT.getByName(String(userId));
	return runInDurableObject(stub, async (_instance, state) =>
		work({
			env: { ...testEnv, ...envOverrides },
			store: new UserStore(state.storage.sql),
			sleep: async () => {},
			now: () => NOW,
		}),
	);
}

/**
 * Runs this user's alarm until nothing in their inbox is waiting. Gives up after 5 seconds: an alarm
 * that fired on its own may still be busy (an album waits 1.5 s for its other photos).
 */
export async function drain(userId: number): Promise<void> {
	const stub = testEnv.USER_BOT.getByName(String(userId));
	for (const deadline = Date.now() + 5000; Date.now() < deadline; ) {
		await runDurableObjectAlarm(stub);
		const waiting = await runInDurableObject(
			stub,
			async (_instance, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM inbox WHERE done_at IS NULL").one().n,
		);
		if (waiting === 0) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("inbox did not drain");
}
