import { runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { t } from "../src/i18n";
import { drain, installFakes, newUserId, testEnv, textUpdate, type Fakes } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

// Each album really waits 1.5 s, and drain() gives up after 5 s: a longer test timeout lets drain's
// own "inbox did not drain" error show instead of a generic timeout.
const SLOW = { timeout: 15_000 };

const botOf = (userId: number) => testEnv.USER_BOT.getByName(String(userId));

/** Two photos of album "g1", queued straight into storage so that no alarm starts before both are in. */
async function queueAlbum(user: number): Promise<void> {
	const album = (fileId: string, updateId: number, caption?: string) =>
		textUpdate(user, undefined, {
			updateId,
			extra: { media_group_id: "g1", photo: [{ file_id: fileId, width: 1, height: 1 }], ...(caption ? { caption } : {}) },
		});
	await runInDurableObject(botOf(user), async (_instance, state) => {
		for (const update of [album("a1", 7001, "Hangisi daha güzel?"), album("a2", 7002)]) {
			state.storage.sql.exec("INSERT INTO inbox (update_id, payload, received_at) VALUES (?, ?, 0)", update.update_id, JSON.stringify(update));
		}
		await state.storage.setAlarm(Date.now());
	});
}

it("answers an album once, with all of its photos and its caption", SLOW, async () => {
	const user = newUserId();
	fakes.addFile("a1", new Uint8Array([1]));
	fakes.addFile("a2", new Uint8Array([2]));
	await queueAlbum(user);
	await drain(user);

	expect(fakes.gemini()).toHaveLength(1);
	expect(fakes.gemini()[0].input[0].content).toEqual([
		{ type: "image", data: "AQ==", mime_type: "image/jpeg" },
		{ type: "image", data: "Ag==", mime_type: "image/jpeg" },
		{ type: "text", text: "Hangisi daha güzel?" },
	]);
	expect(fakes.telegram("sendRichMessage")).toHaveLength(1);
});

it("gives up on a failing album once, with one failure notice", SLOW, async () => {
	const user = newUserId();
	fakes.addFile("a1", new Uint8Array([1]));
	fakes.addFile("a2", new Uint8Array([2]));
	// Every answer is refused, so each attempt throws after the model call.
	fakes.failTelegram("sendRichMessage");
	fakes.failTelegram("sendMessage");
	await queueAlbum(user);
	// One 1.5 s album wait (first attempt only); the retry and the give-up do not wait.
	await drain(user);

	const waiting = await runInDurableObject(
		botOf(user),
		async (_instance, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM inbox WHERE done_at IS NULL").one().n,
	);
	expect(waiting).toBe(0);
	// One handling sequence: two attempts (MAX_ATTEMPTS), not two per photo.
	expect(fakes.gemini()).toHaveLength(2);
	expect(fakes.telegram("sendMessage").filter((body) => body.text === t("tr", "job_failed"))).toHaveLength(1);
});
