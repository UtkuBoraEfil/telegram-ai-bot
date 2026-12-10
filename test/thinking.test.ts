import { beforeEach, expect, it } from "vitest";
import { handleUpdate } from "../src/commands";
import { inBot, installFakes, newUserId, textUpdate, type Fakes } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

async function ask(userId: number, text: string, threadId: number) {
	await inBot(userId, (bot) => handleUpdate(bot, textUpdate(userId, text, { threadId })));
}

it("shows a Düşünüyor… draft in the topic while the model works", async () => {
	const user = newUserId();
	await ask(user, "Merhaba", 7);
	const draft = fakes.telegram("sendMessageDraft")[0];
	expect(draft).toMatchObject({ chat_id: user, message_thread_id: 7, text: "Düşünüyor…" });
	expect(draft.draft_id).toBeGreaterThan(0);
});
