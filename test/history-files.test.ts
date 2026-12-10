import { beforeEach, expect, it } from "vitest";
import { DownloadError, loadFiles, type FileRef } from "../src/attachments";
import { inBot, installFakes, newUserId, type Fakes } from "./helpers";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const TOKEN = "123456:TEST";
const ref = (id: string): FileRef => ({ kind: "text", fileId: id, mime: "text/plain", name: `${id}.txt` });
const answer = { role: "assistant" as const, text: "Tamam." };

it("stores file references with a message and gives them back", async () => {
	await inBot(newUserId(), async (bot) => {
		bot.store.addMessage(0, "user", "Bak.", 1, [ref("a")]);
		bot.store.addMessage(0, "assistant", "Tamam.", 2);
		expect(bot.store.recentMessages(0, 10)).toEqual([
			{ role: "user", text: "Bak.", files: [ref("a")] },
			{ role: "assistant", text: "Tamam." },
		]);
	});
});

it("downloads the newest files and the last earlier ones, up to three, and names the rest", async () => {
	for (const id of ["a", "b", "c", "d"]) fakes.addFile(id, new TextEncoder().encode(id));
	const messages = await loadFiles(TOKEN, [
		{ role: "user", text: "Bir.", files: [ref("a")] },
		answer,
		{ role: "user", text: "", files: [ref("b"), ref("c")] },
		answer,
		{ role: "user", text: "Soru.", files: [ref("d")] },
	]);
	expect(messages[0]).toEqual({ role: "user", text: 'Bir.\n[Earlier file "a.txt" is no longer attached.]' });
	expect(messages[2]?.attachments?.map((file) => file.name)).toEqual(["b.txt", "c.txt"]);
	expect(messages[4]?.attachments?.[0]?.data).toEqual(new TextEncoder().encode("d"));
	expect(fakes.downloads()).toEqual(["d", "b", "c"]);
});

it("turns an earlier file that is gone into a note, but fails when a new file is gone", async () => {
	fakes.addFile("new", new TextEncoder().encode("x"));
	const messages = await loadFiles(TOKEN, [
		{ role: "user", text: "", files: [ref("gone")] },
		answer,
		{ role: "user", text: "Soru.", files: [ref("new")] },
	]);
	expect(messages[0]).toEqual({ role: "user", text: '[File "gone.txt" could not be loaded again.]' });
	await expect(loadFiles(TOKEN, [{ role: "user", text: "Soru.", files: [ref("gone")] }])).rejects.toBeInstanceOf(DownloadError);
});

it("stops sending files from messages older than the last ten", async () => {
	fakes.addFile("old", new TextEncoder().encode("o"));
	fakes.addFile("new", new TextEncoder().encode("n"));
	const filler = Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? { role: "assistant" as const, text: "Tamam." } : { role: "user" as const, text: "Soru." }));
	const messages = await loadFiles(TOKEN, [{ role: "user", text: "Bak.", files: [ref("old")] }, ...filler, { role: "user", text: "Son.", files: [ref("new")] }]);
	expect(messages[0]).toEqual({ role: "user", text: 'Bak.\n[Earlier file "old.txt" is no longer attached.]' });
	expect(fakes.downloads()).toEqual(["new"]);
});

it("fails with its own reason when the newest message's files together go over the limit", async () => {
	fakes.addFile("a", new Uint8Array(8 * 1024 * 1024));
	fakes.addFile("b", new Uint8Array(8 * 1024 * 1024));
	const pdf = (id: string): FileRef => ({ kind: "pdf", fileId: id, mime: "application/pdf", name: `${id}.pdf` });
	await expect(loadFiles(TOKEN, [{ role: "user", text: "", files: [pdf("a"), pdf("b")] }])).rejects.toMatchObject({
		reason: "total too big",
	});
});
