import type { Env } from "./env";

export { Registry } from "./registry";
export { UserBot } from "./user-bot";

export default {
	async fetch(request: Request, _env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/") {
			return new Response("telegram-ai-bot is running. Open /setup to connect it to Telegram.\n");
		}
		return new Response("not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
