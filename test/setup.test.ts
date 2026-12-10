import { runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { REGISTRY_NAME } from "../src/registry";
import { handleSetup } from "../src/setup";
import { webhookSecret } from "../src/telegram";
import { installFakes, testEnv, type Fakes } from "./fakes";

let fakes: Fakes;
beforeEach(async () => {
	fakes = installFakes();
	await runInDurableObject(testEnv.REGISTRY.getByName(REGISTRY_NAME), async (_instance, state) => {
		state.storage.sql.exec("DELETE FROM state");
	});
});

function open(init?: RequestInit): Promise<Response> {
	return handleSetup(new Request("https://bot.example/setup", init), testEnv);
}

function submit(password: string, language = "tr"): Promise<Response> {
	return open({
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", "accept-language": language },
		body: new URLSearchParams({ password }).toString(),
	});
}

it("shows the password form in the browser's language", async () => {
	const turkish = await open({ headers: { "accept-language": "tr-TR,tr;q=0.9" } });
	expect(turkish.headers.get("content-type")).toContain("text/html");
	expect(await turkish.text()).toContain("Kurulum şifresi");
	expect(await (await open()).text()).toContain("Setup password");
	expect((await open({ method: "DELETE" })).status).toBe(405);
	expect(fakes.calls).toEqual([]);
});

it("does nothing with a wrong password", async () => {
	const response = await submit("tahmin");
	expect(response.status).toBe(403);
	expect(await response.text()).toContain("Şifre yanlış.");
	expect(fakes.calls).toEqual([]);
});

it("locks after five wrong passwords", async () => {
	for (let attempt = 0; attempt < 5; attempt++) await submit("tahmin");
	const response = await submit("kurulum-sifresi", "en");
	expect(response.status).toBe(429);
	expect(await response.text()).toContain("Too many wrong attempts");
	expect(fakes.calls).toEqual([]);
});

it("connects the bot to Telegram with the right password", async () => {
	const response = await submit("kurulum-sifresi");
	expect(response.status).toBe(200);

	expect(fakes.telegramMethods()).toEqual(["setWebhook", "setMySettings", "setMyCommands", "setMyCommands", "getMe"]);
	expect(fakes.telegram("setWebhook")[0]).toEqual({
		url: "https://bot.example/webhook",
		secret_token: await webhookSecret(testEnv.TELEGRAM_BOT_TOKEN),
		allowed_updates: ["message", "callback_query"],
		drop_pending_updates: true,
	});
	expect(fakes.telegram("setMySettings")[0]).toEqual({
		has_topics_enabled: true,
		allows_users_to_create_topics: true,
		has_topic_sidebar: true,
		can_join_groups: false,
	});
	const [english, turkish] = fakes.telegram("setMyCommands");
	expect(english.language_code).toBeUndefined();
	expect(english.commands.map((entry: { command: string }) => entry.command)).toEqual([
		"help",
		"model",
		"instructions",
		"delete",
		"deleteall",
		"users",
	]);
	expect(turkish.language_code).toBe("tr");
	expect(turkish.commands.map((entry: { command: string }) => entry.command)).toEqual([
		"yardim",
		"model",
		"talimat",
		"sil",
		"hepsinisil",
		"izinliler",
	]);

	const html = await response.text();
	expect(html).toContain("https://t.me/test_bot");
	expect(html).toContain("/start ŞİFREN");
});

it("reports a failing step and carries on", async () => {
	fakes.failTelegram("setMySettings");
	const html = await (await submit("kurulum-sifresi", "en")).text();
	expect(html).toContain("setMySettings: failed — setMySettings rejected");
	expect(html).toContain("setWebhook: ok");
	expect(fakes.telegramMethods()).toContain("getMe");
});

it("never shows the bot token, even when Telegram cannot be reached", async () => {
	fakes.breakTelegram(5);
	const html = await (await submit("kurulum-sifresi", "en")).text();
	expect(html).toContain("setWebhook: failed — network error");
	expect(html).not.toContain("123456:TEST");
});
