import { beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import { installFakes, testEnv, type Fakes } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

it("answers on / and 404s elsewhere", async () => {
	const root = await worker.fetch(new Request("https://bot.example/"), testEnv);
	expect(root.status).toBe(200);
	expect(await root.text()).toContain("telegram-ai-bot is running");
	expect((await worker.fetch(new Request("https://bot.example/nope"), testEnv)).status).toBe(404);
});

it("has the Durable Object bindings and the fake secrets", () => {
	expect(testEnv.TELEGRAM_BOT_TOKEN).toBe("123456:TEST");
	expect(testEnv.USER_BOT.getByName("1")).toBeDefined();
	expect(testEnv.REGISTRY.getByName("main")).toBeDefined();
});

it("answers Telegram calls with fakes and records them", async () => {
	const response = await fetch("https://api.telegram.org/bot123456:TEST/getMe", { method: "POST", body: "{}" });
	expect(await response.json()).toEqual({ ok: true, result: { id: 1, is_bot: true, username: "test_bot" } });
	expect(fakes.telegramMethods()).toEqual(["getMe"]);
});

it("refuses requests to any host that is not faked", async () => {
	await expect(fetch("https://example.com/")).rejects.toThrow("unexpected request");
});
