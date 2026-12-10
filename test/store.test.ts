import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { UserStore } from "../src/store";
import { newUserId, testEnv } from "./fakes";

/** Runs `work` against the real SQLite storage of a fresh UserBot. */
async function withStore(work: (store: UserStore) => void): Promise<void> {
	const stub = testEnv.USER_BOT.getByName(String(newUserId()));
	await runInDurableObject(stub, async (_instance, state) => work(new UserStore(state.storage.sql)));
}

it("queues each update once and hands them out in update_id order", async () => {
	await withStore((store) => {
		expect(store.nextJob()).toBeNull();
		expect(store.enqueue(20, "b", 1)).toBe(true);
		expect(store.enqueue(10, "a", 2)).toBe(true);
		expect(store.enqueue(20, "again", 3)).toBe(false);

		expect(store.nextJob()).toEqual({ updateId: 10, payload: "a", attempts: 0 });
		store.bumpAttempts(10);
		expect(store.nextJob()?.attempts).toBe(1);
		store.finishJob(10, 5);
		expect(store.nextJob()).toEqual({ updateId: 20, payload: "b", attempts: 0 });
	});
});

it("remembers a finished update until it is purged, without keeping its content", async () => {
	const stub = testEnv.USER_BOT.getByName(String(newUserId()));
	await runInDurableObject(stub, async (_instance, state) => {
		const store = new UserStore(state.storage.sql);
		store.enqueue(10, "gizli içerik", 1);
		store.finishJob(10, 100);

		expect(store.nextJob()).toBeNull();
		expect(store.enqueue(10, "gizli içerik", 2)).toBe(false);
		expect(state.storage.sql.exec("SELECT payload FROM inbox WHERE update_id = 10").one().payload).toBe("");

		store.purgeFinishedJobs(100);
		expect(store.enqueue(10, "x", 3)).toBe(false);
		store.purgeFinishedJobs(101);
		expect(store.enqueue(10, "x", 4)).toBe(true);
	});
});

it("keeps one conversation row per thread", async () => {
	await withStore((store) => {
		expect(store.getConversation(7)).toBeNull();
		store.saveConversation(7, "model-a", 100);
		expect(store.getConversation(7)).toEqual({ threadId: 7, title: null, titleSet: false, modelId: "model-a", updatedAt: 100 });

		store.saveConversation(7, "model-b", 200);
		store.markTitle(7, "Tatil planı");
		expect(store.getConversation(7)).toEqual({ threadId: 7, title: "Tatil planı", titleSet: true, modelId: "model-b", updatedAt: 200 });
	});
});

it("returns the last messages of one thread, oldest first", async () => {
	await withStore((store) => {
		store.addMessage(1, "user", "bir", 1);
		store.addMessage(1, "assistant", "iki", 2);
		store.addMessage(2, "user", "başka konu", 3);
		store.addMessage(1, "user", "üç", 4);

		expect(store.recentMessages(1, 10)).toEqual([
			{ role: "user", text: "bir" },
			{ role: "assistant", text: "iki" },
			{ role: "user", text: "üç" },
		]);
		expect(store.recentMessages(1, 2).map((message) => message.text)).toEqual(["iki", "üç"]);
		expect(store.recentMessages(1, 0)).toEqual([]);
	});
});

it("deletes one thread without touching the others", async () => {
	await withStore((store) => {
		store.saveConversation(1, "m", 1);
		store.saveConversation(2, "m", 1);
		store.addMessage(1, "user", "a", 1);
		store.addMessage(2, "user", "b", 1);

		store.deleteThread(1);
		expect(store.getConversation(1)).toBeNull();
		expect(store.recentMessages(1, 10)).toEqual([]);
		expect(store.recentMessages(2, 10)).toHaveLength(1);
	});
});

it("deletes everything except the daily counter", async () => {
	await withStore((store) => {
		store.saveConversation(1, "m", 1);
		store.addMessage(1, "user", "a", 1);
		store.setSetting("instruction", "kısa yaz");
		store.bumpUsage("2026-12-10");

		store.deleteAll();
		expect(store.getConversation(1)).toBeNull();
		expect(store.recentMessages(1, 10)).toEqual([]);
		expect(store.getSetting("instruction")).toBeNull();
		expect(store.usageOn("2026-12-10")).toBe(1);
	});
});

it("purges conversations not touched since the cutoff", async () => {
	await withStore((store) => {
		store.saveConversation(1, "m", 100);
		store.addMessage(1, "user", "eski", 100);
		store.saveConversation(2, "m", 300);
		store.addMessage(2, "user", "yeni", 300);

		store.purgeOlderThan(200);
		expect(store.getConversation(1)).toBeNull();
		expect(store.recentMessages(1, 10)).toEqual([]);
		expect(store.recentMessages(2, 10)).toHaveLength(1);
	});
});

it("stores, overwrites and removes settings", async () => {
	await withStore((store) => {
		expect(store.getSetting("default_model")).toBeNull();
		store.setSetting("default_model", "a");
		store.setSetting("default_model", "b");
		expect(store.getSetting("default_model")).toBe("b");
		store.deleteSetting("default_model");
		expect(store.getSetting("default_model")).toBeNull();
	});
});

it("counts usage per day", async () => {
	await withStore((store) => {
		expect(store.usageOn("2026-12-10")).toBe(0);
		store.bumpUsage("2026-12-10");
		store.bumpUsage("2026-12-10");
		store.bumpUsage("2026-12-11");
		expect(store.usageOn("2026-12-10")).toBe(2);
		expect(store.usageOn("2026-12-11")).toBe(1);
	});
});

it("finds the unfinished updates of an album even when finished ones have no content left", async () => {
	const update = (id: number, group?: string) => JSON.stringify({ update_id: id, message: { message_id: id, media_group_id: group } });
	await withStore((store) => {
		store.enqueue(1, update(1, "g"), 1);
		store.enqueue(2, update(2, "g"), 1);
		store.enqueue(3, update(3, "g"), 1);
		store.enqueue(4, update(4, "other"), 1);
		store.enqueue(5, update(5), 1);
		// A finished row keeps an empty payload, which is not valid JSON.
		store.finishJob(1, 2);
		expect(store.albumJobs("g").map((job) => job.updateId)).toEqual([2, 3]);
	});
});
