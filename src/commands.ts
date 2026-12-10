import { incomingOf, MAX_BYTES, MAX_TOTAL_BYTES, mbOf, type FileRef } from "./attachments";
import { handleChat, type BotContext, type ChatInput } from "./chat";
import { langFor, t, type Lang } from "./i18n";
import { availableModels, resolveModel } from "./models";
import {
	callTelegram,
	hasContent,
	sendText,
	targetOf,
	TelegramError,
	type InlineKeyboard,
	type TgCallbackQuery,
	type TgMessage,
	type TgUpdate,
} from "./telegram";

const INSTRUCTION_MAX_LENGTH = 2000;

type CommandName = "help" | "model" | "instructions" | "delete" | "deleteall";

/** Turkish and English names both always work, whatever the user's language. */
const COMMANDS: Record<string, CommandName> = {
	start: "help",
	yardim: "help",
	help: "help",
	model: "model",
	talimat: "instructions",
	instructions: "instructions",
	sil: "delete",
	delete: "delete",
	hepsinisil: "deleteall",
	deleteall: "deleteall",
};

/** Splits "/name@bot args" into its name (lower case) and arguments. Null if the text is not a command. */
export function parseCommand(text: string): { name: string; args: string } | null {
	const match = /^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
	if (!match) return null;
	return { name: (match[1] ?? "").toLowerCase(), args: (match[2] ?? "").trim() };
}

/**
 * Entry point for one update of an allowed user. `album` holds the other messages of an album
 * (photos or files sent together), which are answered together with this one.
 */
export async function handleUpdate(bot: BotContext, update: TgUpdate, album: TgMessage[] = []): Promise<void> {
	if (update.callback_query) {
		await handleCallback(bot, update.callback_query);
		return;
	}
	const message = update.message;
	if (!message) return;
	const lang = langFor(message.from?.language_code);
	const token = bot.env.TELEGRAM_BOT_TOKEN;

	// Telegram also sends service messages (a topic was created or renamed); they need no answer.
	if (!hasContent(message)) return;
	if (message.text === undefined) {
		const input = chatInput([message, ...album]);
		if (input !== null && "tooBig" in input) {
			const key = input.tooBig === "total" ? "files_too_big_total" : "file_too_big";
			await sendText(token, targetOf(message), t(lang, key, { mb: input.maxMb }));
		} else if (input === null) {
			await sendText(token, targetOf(message), t(lang, "unsupported_message"));
		} else {
			await handleChat(bot, message, lang, input);
		}
		return;
	}
	const command = parseCommand(message.text);
	if (!command) {
		await handleChat(bot, message, lang, { text: message.text, files: [] });
		return;
	}
	const name = COMMANDS[command.name];
	if (!name) {
		await sendText(token, targetOf(message), t(lang, "unknown_command"));
		return;
	}
	await runCommand(bot, message, lang, name, command.args);
}

type TooBig = { tooBig: "file" | "total"; maxMb: number };

/**
 * What a message without text (and the rest of its album) asks the model: the first caption and
 * every readable file. `tooBig` says whether one file or all of them together went over the size
 * limit `maxMb`; null means nothing in it can be read.
 */
function chatInput(messages: TgMessage[]): ChatInput | TooBig | null {
	const text = messages.map((message) => message.caption ?? "").find((caption) => caption !== "") ?? "";
	const files: FileRef[] = [];
	let total = 0;
	for (const message of messages) {
		const incoming = incomingOf(message);
		if (incoming.type === "too_big") return { tooBig: "file", maxMb: incoming.maxMb };
		if (incoming.type === "voice") return { text, files: [], voice: { fileId: incoming.fileId, mime: incoming.mime } };
		if (incoming.type === "file") {
			files.push(incoming.file);
			// A missing size counts as the largest the kind allows, so it cannot slip past the total.
			total += incoming.size ?? MAX_BYTES[incoming.file.kind];
		}
	}
	if (total > MAX_TOTAL_BYTES) return { tooBig: "total", maxMb: mbOf(MAX_TOTAL_BYTES) };
	return files.length > 0 ? { text, files } : null;
}

async function runCommand(
	bot: BotContext,
	message: TgMessage,
	lang: Lang,
	name: CommandName,
	args: string,
): Promise<void> {
	const { env, store } = bot;
	const token = env.TELEGRAM_BOT_TOKEN;
	const target = targetOf(message);

	switch (name) {
		case "help":
			await sendText(token, target, t(lang, "help"));
			return;

		case "model": {
			const models = availableModels(env);
			const current = resolveModel(
				env,
				store.getConversation(target.threadId)?.modelId ?? store.getSetting("default_model"),
			);
			if (!current) {
				await sendText(token, target, t(lang, "model_none"));
				return;
			}
			const keyboard: InlineKeyboard = models.map((model) => [
				{ text: (model.id === current.id ? "✓ " : "") + model.label, callback_data: `mdl:${model.id}` },
			]);
			await sendText(token, target, t(lang, "model_pick", { model: current.label }), keyboard);
			return;
		}

		case "instructions": {
			if (args === "") {
				const current = store.getSetting("instruction");
				await sendText(
					token,
					target,
					current ? t(lang, "instruction_show", { text: current }) : t(lang, "instruction_empty"),
				);
			} else if (args.toLowerCase() === "sil" || args.toLowerCase() === "clear") {
				store.deleteSetting("instruction");
				await sendText(token, target, t(lang, "instruction_cleared"));
			} else if (args.length > INSTRUCTION_MAX_LENGTH) {
				await sendText(token, target, t(lang, "instruction_too_long", { max: INSTRUCTION_MAX_LENGTH }));
			} else {
				store.setSetting("instruction", args);
				await sendText(token, target, t(lang, "instruction_saved"));
			}
			return;
		}

		case "delete":
			store.deleteThread(target.threadId);
			await sendText(token, target, t(lang, "deleted_thread"));
			return;

		case "deleteall":
			await sendText(token, target, t(lang, "delete_all_confirm"), [
				[
					{ text: t(lang, "btn_yes_delete"), callback_data: "del:yes" },
					{ text: t(lang, "btn_cancel"), callback_data: "del:no" },
				],
			]);
			return;
	}
}

/** Button presses: "mdl:<model id>" picks a model, "del:yes" / "del:no" answers the delete-all question. */
async function handleCallback(bot: BotContext, callback: TgCallbackQuery): Promise<void> {
	const { env, store } = bot;
	const token = env.TELEGRAM_BOT_TOKEN;
	const lang = langFor(callback.from.language_code);
	const data = callback.data ?? "";
	const message = callback.message;
	let notice = "";
	let replacement: string | null = null;

	if (message && data.startsWith("mdl:")) {
		const model = availableModels(env).find((candidate) => candidate.id === data.slice(4));
		if (model) {
			store.saveConversation(targetOf(message).threadId, model.id, bot.now());
			store.setSetting("default_model", model.id);
			replacement = t(lang, "model_set", { model: model.label });
		} else {
			notice = t(lang, "model_unavailable");
		}
	} else if (message && data === "del:yes") {
		store.deleteAll();
		replacement = t(lang, "delete_all_done");
	} else if (message && data === "del:no") {
		replacement = t(lang, "delete_all_cancelled");
	}

	await quietly(callTelegram(token, "answerCallbackQuery", { callback_query_id: callback.id, text: notice }));
	if (message && replacement !== null) {
		await callTelegram(token, "editMessageText", {
			chat_id: message.chat.id,
			message_id: message.message_id,
			text: replacement,
		});
	}
}

/** For Telegram calls whose refusal does not matter, like answering a button press that has expired. */
export async function quietly(call: Promise<unknown>): Promise<void> {
	try {
		await call;
	} catch (error) {
		if (!(error instanceof TelegramError)) throw error;
	}
}
