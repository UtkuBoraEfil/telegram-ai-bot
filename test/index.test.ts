import { beforeEach, expect, it } from "vitest";
import worker from "../src/index";
import { drain, installFakes, newUserId, testEnv, textUpdate, webhookRequest, type Fakes } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const get = (path: string) => worker.fetch(new Request(`https://bot.example${path}`), testEnv);

it("routes /setup to the setup page", async () => {
	const response = await get("/setup");
	expect(response.status).toBe(200);
	expect(await response.text()).toContain("<form");
});

it("accepts the webhook only as a POST with the right secret", async () => {
	expect((await get("/webhook")).status).toBe(404);
	const update = textUpdate(newUserId(), "Merhaba");
	expect((await worker.fetch(await webhookRequest(update, "wrong"), testEnv)).status).toBe(403);
	expect((await worker.fetch(await webhookRequest(update), testEnv)).status).toBe(200);
});

it("takes a question from the webhook all the way to an answer", async () => {
	const owner = newUserId();
	await worker.fetch(await webhookRequest(textUpdate(owner, "/start kurulum-sifresi")), testEnv);
	await worker.fetch(await webhookRequest(textUpdate(owner, "Merhaba", { threadId: 5 })), testEnv);
	await drain(owner);

	expect(fakes.gemini()[0].input).toEqual([{ type: "user_input", content: "Merhaba" }]);
	expect(fakes.telegram("sendRichMessage")).toEqual([
		{ chat_id: owner, message_thread_id: 5, rich_message: { markdown: "Cevap" } },
	]);
	expect(fakes.telegram("editForumTopic")).toEqual([{ chat_id: owner, message_thread_id: 5, name: "Cevap" }]);
});
