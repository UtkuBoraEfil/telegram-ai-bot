import type { Env } from "./env";
import { langFor, t, type Lang, type StringKey } from "./i18n";
import { availableModels } from "./models";
import { REGISTRY_NAME } from "./registry";
import { callTelegram, TelegramError, webhookSecret } from "./telegram";

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(lang: Lang, body: string, status = 200): Response {
	const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(t(lang, "setup_title"))}</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; }
input, button { font: inherit; padding: .5rem .75rem; }
li.failed { color: #b00020; }
.warning { color: #b00020; }
</style>
</head>
<body>
<h1>${escapeHtml(t(lang, "setup_title"))}</h1>
${body}
</body>
</html>`;
	return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/** Only Telegram's own description is shown; other errors could carry the request URL, which holds the token. */
function reasonOf(error: unknown): string {
	return error instanceof TelegramError ? error.description : "network error";
}

function form(lang: Lang, error?: StringKey): string {
	return `${error ? `<p class="warning">${escapeHtml(t(lang, error))}</p>` : ""}
<p>${escapeHtml(t(lang, "setup_intro"))}</p>
<form method="post">
<label>${escapeHtml(t(lang, "setup_password"))}<br><input type="password" name="password" required autofocus></label>
<button type="submit">${escapeHtml(t(lang, "setup_button"))}</button>
</form>`;
}

function commandMenu(lang: Lang): { command: string; description: string }[] {
	const names =
		lang === "tr"
			? ["yardim", "model", "talimat", "sil", "hepsinisil", "izinliler"]
			: ["help", "model", "instructions", "delete", "deleteall", "users"];
	const descriptions: StringKey[] = ["cmd_help", "cmd_model", "cmd_instructions", "cmd_delete", "cmd_deleteall", "cmd_users"];
	return names.map((command, index) => ({ command, description: t(lang, descriptions[index] ?? "cmd_help") }));
}

/** GET shows the password form; POST connects the bot to Telegram. Safe to run again at any time. */
export async function handleSetup(request: Request, env: Env): Promise<Response> {
	const lang = langFor(request.headers.get("accept-language") ?? undefined);
	if (request.method === "GET") return page(lang, form(lang));
	if (request.method !== "POST") return new Response("method not allowed", { status: 405 });

	const password = String((await request.formData()).get("password") ?? "");
	const check = await env.REGISTRY.getByName(REGISTRY_NAME).checkPassword(password);
	if (check === "locked") return page(lang, form(lang, "setup_locked"), 429);
	if (check === "wrong") return page(lang, form(lang, "setup_wrong"), 403);

	const token = env.TELEGRAM_BOT_TOKEN;
	const steps: [label: string, method: string, body: Record<string, unknown>][] = [
		[
			"setWebhook",
			"setWebhook",
			{
				url: `${new URL(request.url).origin}/webhook`,
				secret_token: await webhookSecret(token),
				allowed_updates: ["message", "callback_query"],
				drop_pending_updates: true,
			},
		],
		[
			"setMySettings",
			"setMySettings",
			{ has_topics_enabled: true, allows_users_to_create_topics: true, has_topic_sidebar: true, can_join_groups: false },
		],
		["setMyCommands (en)", "setMyCommands", { commands: commandMenu("en") }],
		["setMyCommands (tr)", "setMyCommands", { commands: commandMenu("tr"), language_code: "tr" }],
	];

	const lines: string[] = [];
	for (const [label, method, body] of steps) {
		try {
			await callTelegram(token, method, body);
			lines.push(`<li>${escapeHtml(label)}: ${escapeHtml(t(lang, "setup_ok"))}</li>`);
		} catch (error) {
			lines.push(`<li class="failed">${escapeHtml(label)}: ${escapeHtml(t(lang, "setup_failed"))} — ${escapeHtml(reasonOf(error))}</li>`);
		}
	}

	let botLink = "";
	try {
		const me = await callTelegram<{ username?: string }>(token, "getMe");
		lines.push(`<li>getMe: @${escapeHtml(me.username ?? "?")}</li>`);
		if (me.username) {
			botLink = `<p><a href="https://t.me/${escapeHtml(me.username)}">${escapeHtml(t(lang, "setup_open_bot"))} (@${escapeHtml(me.username)})</a></p>`;
		}
	} catch (error) {
		lines.push(`<li class="failed">getMe: ${escapeHtml(t(lang, "setup_failed"))} — ${escapeHtml(reasonOf(error))}</li>`);
	}

	const warning =
		availableModels(env).length === 0 ? `<p class="warning">${escapeHtml(t(lang, "setup_no_models"))}</p>` : "";
	return page(lang, `<ul>${lines.join("")}</ul>${warning}<p>${escapeHtml(t(lang, "setup_next"))}</p>${botLink}`);
}
