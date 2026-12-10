import { DownloadError, downloadFile, loadFiles, MAX_BYTES, MAX_TOTAL_BYTES, mbOf, type FileRef } from "./attachments";
import { intSetting, webSearchOn, type Env } from "./env";
import { t, type Lang } from "./i18n";
import { resolveModel, titleModel, transcriptionModel } from "./models";
import { providerFor } from "./providers";
import {
	parseEffort,
	ProviderError,
	type ChatMessage,
	type GenerateRequest,
	type GenerateResult,
	type Provider,
	type Source,
} from "./providers/types";
import type { UserStore } from "./store";
import {
	callTelegram,
	sendAnswer,
	sendText,
	sendThinking,
	sendTyping,
	targetOf,
	type Target,
	type TgMessage,
} from "./telegram";

/** Everything a handler needs. `sleep` and `now` are injected so tests control time. */
export interface BotContext {
	env: Env;
	store: UserStore;
	sleep(ms: number): Promise<void>;
	now(): number;
}

const RETRY_DELAYS_MS = [2000, 6000];
const TYPING_INTERVAL_MS = 4000;
/** A draft lasts 30 seconds; refreshing it every 20 keeps "Thinking…" on screen during long answers. */
const THINKING_INTERVAL_MS = 20000;
const TITLE_MAX_LENGTH = 60;

/** What the user sent: text (or a photo's caption), files, or a voice message. */
export interface ChatInput {
	text: string;
	files: FileRef[];
	voice?: { fileId: string; mime: string };
}

/** A web address that is safe inside a Markdown link: http(s) only, no spaces or brackets. Null otherwise. */
function linkUrl(url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
	return parsed.href.replace(/[()\s<>]/g, (char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
}

/** The answer with a numbered list of the web pages it drew on. */
export function withSources(text: string, sources: Source[], lang: Lang): string {
	const lines = sources.flatMap((source) => {
		const url = linkUrl(source.url);
		if (!url) return [];
		const title = source.title.replace(/[\\`*_[\]<>|#\n\r]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || url;
		return [`[${title}](${url})`];
	});
	if (lines.length === 0) return text;
	const list = lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
	return `${text}\n\n**${t(lang, "sources")}**\n${list}`;
}

/** "2026-12-10" for a time in milliseconds, in UTC. */
export function utcDay(now: number): string {
	return new Date(now).toISOString().slice(0, 10);
}

export function systemPrompt(now: number, instruction: string | null): string {
	const parts = [
		`Today's date is ${utcDay(now)}.`,
		"Reply in the language of the user's message.",
		"Your reply is shown in Telegram as a rich message. Use GitHub-flavored Markdown (headings, lists, tables, code blocks) where it helps, and keep answers concise.",
	];
	if (instruction) parts.push(`The user's standing instructions:\n${instruction}`);
	return parts.join("\n\n");
}

/** Keeps "typing…" and a "Thinking…" draft on screen while `work` runs. */
async function withTyping<T>(token: string, target: Target, lang: Lang, work: () => Promise<T>): Promise<T> {
	const text = t(lang, "thinking");
	// Any non-zero id works; the same id within one answer lets Telegram update the draft in place.
	const draftId = (Date.now() % 2_000_000_000) + 1;
	await Promise.all([sendTyping(token, target), sendThinking(token, target, draftId, text)]);
	const typing = setInterval(() => void sendTyping(token, target), TYPING_INTERVAL_MS);
	const thinking = setInterval(() => void sendThinking(token, target, draftId, text), THINKING_INTERVAL_MS);
	try {
		return await work();
	} finally {
		clearInterval(typing);
		clearInterval(thinking);
	}
}

/** Retries a busy or rate-limited provider twice, waiting longer each time. */
async function generateWithRetry(
	bot: BotContext,
	provider: Provider,
	request: GenerateRequest,
): Promise<GenerateResult> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await provider.generate(request);
		} catch (error) {
			const retryable =
				error instanceof ProviderError && (error.kind === "overloaded" || error.kind === "rate_limited");
			const delay = RETRY_DELAYS_MS[attempt];
			if (!retryable || delay === undefined) throw error;
			await bot.sleep(delay);
		}
	}
}

/** Answers one question: daily limit, model, history, provider call, reply, storage, topic title. */
export async function handleChat(bot: BotContext, message: TgMessage, lang: Lang, input: ChatInput): Promise<void> {
	const { env, store } = bot;
	const token = env.TELEGRAM_BOT_TOKEN;
	const target = targetOf(message);
	let question = input.text;
	const now = bot.now();
	const day = utcDay(now);

	const limit = intSetting(env.DAILY_MESSAGE_LIMIT, 200);
	if (limit > 0 && store.usageOn(day) >= limit) {
		await sendText(token, target, t(lang, "limit_reached", { limit }));
		return;
	}

	const conversation = store.getConversation(target.threadId);
	const model = resolveModel(env, conversation?.modelId ?? store.getSetting("default_model"));
	if (!model) {
		await sendText(token, target, t(lang, "model_none"));
		return;
	}
	if (conversation && conversation.modelId !== model.id) {
		store.saveConversation(target.threadId, model.id, now);
		await sendText(token, target, t(lang, "model_fallback", { model: model.label }));
	}

	if (input.voice) {
		const transcript = await transcribe(bot, target, lang, input.voice);
		if (transcript === null) return;
		question = transcript;
	}

	const historyLimit = Math.max(intSetting(env.HISTORY_MAX_MESSAGES, 40) - 1, 0);
	const stored = [...store.recentMessages(target.threadId, historyLimit), { role: "user" as const, text: question, files: input.files }];
	while (stored[0]?.role === "assistant") stored.shift();

	let result: GenerateResult;
	try {
		result = await withTyping(token, target, lang, async () => {
			const messages: ChatMessage[] = await loadFiles(token, stored);
			return generateWithRetry(bot, providerFor(env, model.provider), {
				model: model.id,
				system: systemPrompt(now, store.getSetting("instruction")),
				messages,
				effort: parseEffort(env.THINKING_EFFORT),
				refusalFallback: model.refusalFallback,
				webSearch: webSearchOn(env),
			});
		});
	} catch (error) {
		if (error instanceof DownloadError) {
			console.log(JSON.stringify({ event: "download_failed", reason: error.reason }));
			// Sending the same files again cannot help when together they are over the limit.
			const notice =
				error.reason === "total too big"
					? t(lang, "files_too_big_total", { mb: mbOf(MAX_TOTAL_BYTES) })
					: t(lang, "file_download_failed");
			await sendText(token, target, notice);
			return;
		}
		if (!(error instanceof ProviderError)) throw error;
		console.log(JSON.stringify({ event: "provider_error", kind: error.kind, detail: error.detail, model: model.id }));
		await sendText(token, target, t(lang, `err_${error.kind}`));
		return;
	}

	// Send first, store second: if sending fails the job is retried without leaving a duplicate in the history.
	await sendAnswer(token, target, withSources(result.text, result.sources, lang));
	const isFirstAnswer = store.getConversation(target.threadId)?.titleSet !== true;
	store.saveConversation(target.threadId, model.id, now);
	store.addMessage(target.threadId, "user", question, now, input.files);
	store.addMessage(target.threadId, "assistant", result.text, now);
	store.bumpUsage(day);
	console.log(
		JSON.stringify({
			event: "answered",
			model: model.id,
			input_tokens: result.usage.inputTokens,
			output_tokens: result.usage.outputTokens,
			files: input.files.length,
			sources: result.sources.length,
		}),
	);

	const topic = question !== "" ? question : input.files.map((file) => file.name).join(", ");
	if (isFirstAnswer && target.threadId !== 0) await nameTopic(bot, target, topic, result.text);
}

/** Turns a voice message into text with Gemini and shows it to the user. Null when that failed (the user was told). */
async function transcribe(
	bot: BotContext,
	target: Target,
	lang: Lang,
	voice: { fileId: string; mime: string },
): Promise<string | null> {
	const token = bot.env.TELEGRAM_BOT_TOKEN;
	const model = transcriptionModel(bot.env);
	if (!model) {
		await sendText(token, target, t(lang, "voice_needs_gemini"));
		return null;
	}
	const provider = providerFor(bot.env, "gemini");
	try {
		const transcript = await withTyping(token, target, lang, async () => {
			const data = await downloadFile(token, voice.fileId, MAX_BYTES.voice);
			if (!provider.transcribe) throw new ProviderError("unknown", "no transcription");
			return provider.transcribe(model.id, { mime: voice.mime, data });
		});
		await sendText(token, target, t(lang, "voice_heard", { text: transcript }));
		return transcript;
	} catch (error) {
		if (error instanceof DownloadError) {
			console.log(JSON.stringify({ event: "download_failed", reason: error.reason }));
			await sendText(token, target, t(lang, "file_download_failed"));
			return null;
		}
		if (!(error instanceof ProviderError)) throw error;
		console.log(JSON.stringify({ event: "transcribe_failed", kind: error.kind, detail: error.detail }));
		await sendText(token, target, t(lang, "voice_failed"));
		return null;
	}
}

/** Gives the topic a short title once. Failure is not worth bothering the user about. */
async function nameTopic(bot: BotContext, target: Target, question: string, answer: string): Promise<void> {
	const { env, store } = bot;
	// Marked first, so a failing title model is not called again on every message.
	store.markTitle(target.threadId, null);
	const model = titleModel(env);
	if (!model) return;
	try {
		const result = await providerFor(env, model.provider).generate({
			model: model.id,
			system:
				"Write a title of 3 to 5 words for this conversation, in the language of the question. Output only the title: no quotes, no Markdown, no full stop.",
			messages: [{ role: "user", text: `Question:\n${question.slice(0, 1000)}\n\nAnswer:\n${answer.slice(0, 1000)}` }],
			effort: "low",
		});
		const title = (result.text.trim().split("\n")[0] ?? "")
			.replace(/^[#*"'“”\s]+|[*"'“”.\s]+$/g, "")
			.slice(0, TITLE_MAX_LENGTH);
		if (title === "") return;
		await callTelegram(env.TELEGRAM_BOT_TOKEN, "editForumTopic", {
			chat_id: target.chatId,
			message_thread_id: target.threadId,
			name: title,
		});
		store.markTitle(target.threadId, title);
	} catch (error) {
		console.log(JSON.stringify({ event: "title_failed", error: error instanceof Error ? error.name : "unknown" }));
	}
}
