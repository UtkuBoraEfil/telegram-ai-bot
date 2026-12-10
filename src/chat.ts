import { intSetting, type Env } from "./env";
import { t, type Lang } from "./i18n";
import { resolveModel, titleModel } from "./models";
import { providerFor } from "./providers";
import {
	parseEffort,
	ProviderError,
	type ChatMessage,
	type GenerateRequest,
	type GenerateResult,
	type Provider,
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

/** Keeps "typing…" and the "Thinking…" draft on screen while `work` runs. */
async function withTyping<T>(token: string, target: Target, work: () => Promise<T>): Promise<T> {
	// Any non-zero id works; the same id within one answer lets Telegram update the draft in place.
	const draftId = (Date.now() % 2_000_000_000) + 1;
	await Promise.all([sendTyping(token, target), sendThinking(token, target, draftId)]);
	const typing = setInterval(() => void sendTyping(token, target), TYPING_INTERVAL_MS);
	const thinking = setInterval(() => void sendThinking(token, target, draftId), THINKING_INTERVAL_MS);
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
export async function handleChat(bot: BotContext, message: TgMessage, lang: Lang): Promise<void> {
	const { env, store } = bot;
	const token = env.TELEGRAM_BOT_TOKEN;
	const target = targetOf(message);
	const question = message.text ?? "";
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

	const historyLimit = Math.max(intSetting(env.HISTORY_MAX_MESSAGES, 40) - 1, 0);
	const messages: ChatMessage[] = [...store.recentMessages(target.threadId, historyLimit), { role: "user", text: question }];
	while (messages[0]?.role === "assistant") messages.shift();

	let result: GenerateResult;
	try {
		result = await withTyping(token, target, () =>
			generateWithRetry(bot, providerFor(env, model.provider), {
				model: model.id,
				system: systemPrompt(now, store.getSetting("instruction")),
				messages,
				effort: parseEffort(env.THINKING_EFFORT),
				refusalFallback: model.refusalFallback,
			}),
		);
	} catch (error) {
		if (!(error instanceof ProviderError)) throw error;
		console.log(JSON.stringify({ event: "provider_error", kind: error.kind, detail: error.detail, model: model.id }));
		await sendText(token, target, t(lang, `err_${error.kind}`));
		return;
	}

	// Send first, store second: if sending fails the job is retried without leaving a duplicate in the history.
	await sendAnswer(token, target, result.text);
	const isFirstAnswer = store.getConversation(target.threadId)?.titleSet !== true;
	store.saveConversation(target.threadId, model.id, now);
	store.addMessage(target.threadId, "user", question, now);
	store.addMessage(target.threadId, "assistant", result.text, now);
	store.bumpUsage(day);
	console.log(
		JSON.stringify({
			event: "answered",
			model: model.id,
			input_tokens: result.usage.inputTokens,
			output_tokens: result.usage.outputTokens,
		}),
	);

	if (isFirstAnswer && target.threadId !== 0) await nameTopic(bot, target, question, result.text);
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
