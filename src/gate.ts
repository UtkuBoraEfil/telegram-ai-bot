import { handleAccess } from "./access";
import type { Env } from "./env";
import { REGISTRY_NAME } from "./registry";
import { secretMatches, webhookSecret, type TgUpdate } from "./telegram";

const ok = () => new Response("ok");

/**
 * POST /webhook. Checks that the request comes from Telegram, drops everything that is not a
 * private chat, asks the Registry who the sender is and hands allowed people's updates to their
 * UserBot. Stores nothing and calls no model.
 */
export async function handleWebhook(request: Request, env: Env): Promise<Response> {
	const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
	if (!(await secretMatches(given, await webhookSecret(env.TELEGRAM_BOT_TOKEN)))) {
		return new Response("forbidden", { status: 403 });
	}

	let update: TgUpdate;
	try {
		update = (await request.json()) as TgUpdate;
	} catch {
		return ok();
	}
	const from = update.message?.from ?? update.callback_query?.from;
	const chat = update.message?.chat ?? update.callback_query?.message?.chat;
	if (!from || !chat || chat.type !== "private") return ok();

	try {
		const registry = env.REGISTRY.getByName(REGISTRY_NAME);
		const status = await registry.statusOf(from.id);
		if (!(await handleAccess(env, registry, update, from, status))) {
			await env.USER_BOT.getByName(String(from.id)).enqueue(update);
		}
	} catch (error) {
		// A 500 makes Telegram send the update again; the inbox ignores an update it already holds.
		console.error(
			JSON.stringify({
				event: "gate_failed",
				update_id: update.update_id,
				error: error instanceof Error ? error.name : "unknown",
			}),
		);
		return new Response("error", { status: 500 });
	}
	return ok();
}
