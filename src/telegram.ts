export interface TgUser {
	id: number;
	first_name?: string;
	last_name?: string;
	username?: string;
	language_code?: string;
}

export interface TgChat {
	id: number;
	type: string;
}

export interface TgPhotoSize {
	file_id: string;
	width: number;
	height: number;
	file_size?: number;
}

export interface TgDocument {
	file_id: string;
	file_name?: string;
	mime_type?: string;
	file_size?: number;
}

export interface TgVoice {
	file_id: string;
	duration: number;
	mime_type?: string;
	file_size?: number;
}

export interface TgMessage {
	message_id: number;
	chat: TgChat;
	from?: TgUser;
	text?: string;
	/** The text written under a photo or file. */
	caption?: string;
	message_thread_id?: number;
	/** Shared by the messages of one album (several photos or files sent together). */
	media_group_id?: string;
	/** The same photo in several sizes, smallest first. */
	photo?: TgPhotoSize[];
	document?: TgDocument;
	voice?: TgVoice;
}

/** Message fields that carry something a person sent. Anything else without text is a service message. */
const CONTENT_FIELDS = [
	"photo",
	"document",
	"voice",
	"audio",
	"video",
	"video_note",
	"animation",
	"sticker",
	"contact",
	"location",
	"venue",
	"poll",
	"dice",
	"story",
];

/** True for messages a person sent, false for service messages such as "topic created". */
export function hasContent(message: TgMessage): boolean {
	return message.text !== undefined || CONTENT_FIELDS.some((field) => field in message);
}

export interface TgCallbackQuery {
	id: string;
	from: TgUser;
	data?: string;
	message?: TgMessage;
}

export interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	callback_query?: TgCallbackQuery;
}

/** Where a reply goes. `threadId` 0 means the chat has no topic. */
export interface Target {
	chatId: number;
	threadId: number;
}

export type InlineKeyboard = { text: string; callback_data: string }[][];

export const PLAIN_LIMIT = 4096;
export const RICH_LIMIT = 32768;

/** Telegram answered, but with `ok: false`. */
export class TelegramError extends Error {
	constructor(
		readonly method: string,
		readonly status: number,
		readonly description: string,
	) {
		super(`Telegram ${method} failed (${status}): ${description}`);
		this.name = "TelegramError";
	}
}

/**
 * A Telegram error description that is safe to log: cut before the first quote, where Telegram
 * may echo part of the sent text, and limited to 120 characters.
 */
export function safeDescription(description: string): string {
	return (description.split(/["'“”‘’`]/)[0] ?? "").slice(0, 120);
}

export async function callTelegram<T = unknown>(
	token: string,
	method: string,
	body: Record<string, unknown> = {},
): Promise<T> {
	const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const data = (await response.json().catch(() => null)) as {
		ok?: boolean;
		result?: T;
		description?: string;
	} | null;
	if (!data?.ok) throw new TelegramError(method, response.status, data?.description ?? "no description");
	return data.result as T;
}

export function targetOf(message: TgMessage): Target {
	return { chatId: message.chat.id, threadId: message.message_thread_id ?? 0 };
}

function address(target: Target): Record<string, unknown> {
	return target.threadId === 0
		? { chat_id: target.chatId }
		: { chat_id: target.chatId, message_thread_id: target.threadId };
}

/** "Ada Lovelace (@ada)", or the numeric id when Telegram gave no name. */
export function displayName(user: TgUser): string {
	const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || String(user.id);
	return user.username ? `${name} (@${user.username})` : name;
}

/** Splits text into parts of at most `limit` characters, preferring paragraph, line, then word breaks. */
export function splitText(text: string, limit: number): string[] {
	const parts: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		const window = rest.slice(0, limit);
		let cut = window.lastIndexOf("\n\n");
		if (cut < limit / 2) cut = window.lastIndexOf("\n");
		if (cut < limit / 2) cut = window.lastIndexOf(" ");
		if (cut < limit / 2) cut = limit;
		parts.push(rest.slice(0, cut).trimEnd());
		rest = rest.slice(cut).trimStart();
	}
	if (rest.length > 0) parts.push(rest);
	return parts;
}

/** Sends plain text, split at 4096 characters. The keyboard goes on the last part. */
export async function sendText(
	token: string,
	target: Target,
	text: string,
	keyboard?: InlineKeyboard,
): Promise<void> {
	const parts = splitText(text, PLAIN_LIMIT);
	for (let index = 0; index < parts.length; index++) {
		const last = index === parts.length - 1;
		await callTelegram(token, "sendMessage", {
			...address(target),
			text: parts[index],
			...(last && keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
		});
	}
}

/** Sends a model answer as rich Markdown; a part Telegram rejects is sent again as plain text. */
export async function sendAnswer(token: string, target: Target, markdown: string): Promise<void> {
	for (const part of splitText(markdown, RICH_LIMIT)) {
		try {
			await callTelegram(token, "sendRichMessage", {
				...address(target),
				rich_message: { markdown: part },
			});
		} catch (error) {
			if (!(error instanceof TelegramError)) throw error;
			console.log(JSON.stringify({ event: "rich_failed", description: safeDescription(error.description) }));
			await sendText(token, target, part);
		}
	}
}

/** Shows "typing…" for about five seconds. Never throws: the indicator is cosmetic. */
export async function sendTyping(token: string, target: Target): Promise<void> {
	try {
		await callTelegram(token, "sendChatAction", { ...address(target), action: "typing" });
	} catch (error) {
		// Cosmetic, so never fatal; logged without content to see why Telegram refused it.
		console.log(
			JSON.stringify({
				event: "typing_failed",
				description: error instanceof TelegramError ? safeDescription(error.description) : "network error",
			}),
		);
	}
}

/**
 * Shows Telegram's own "Thinking…" placeholder in the chat: a message draft with empty text. A draft
 * disappears after 30 seconds unless refreshed, and the real answer replaces it. Cosmetic, never fatal.
 */
export async function sendThinking(token: string, target: Target, draftId: number, text: string): Promise<void> {
	try {
		await callTelegram(token, "sendMessageDraft", { ...address(target), draft_id: draftId, text });
	} catch (error) {
		console.log(
			JSON.stringify({
				event: "thinking_failed",
				description: error instanceof TelegramError ? safeDescription(error.description) : "network error",
			}),
		);
	}
}

async function sha256(text: string): Promise<ArrayBuffer> {
	return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

/** The webhook secret is derived from the bot token, so no separate secret has to be configured. */
export async function webhookSecret(token: string): Promise<string> {
	const digest = new Uint8Array(await sha256(`webhook:${token}`));
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison. Both sides are hashed first, so length does not leak either. */
export async function secretMatches(given: string, expected: string): Promise<boolean> {
	const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
	return crypto.subtle.timingSafeEqual(a, b);
}
