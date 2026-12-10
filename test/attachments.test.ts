import { beforeEach, expect, it } from "vitest";
import { DownloadError, downloadFile, incomingOf, MAX_BYTES } from "../src/attachments";
import type { TgMessage } from "../src/telegram";
import { installFakes, type Fakes } from "./fakes";

let fakes: Fakes;
beforeEach(() => {
	fakes = installFakes();
});

const base = { message_id: 1, chat: { id: 5, type: "private" } };
const message = (fields: Partial<TgMessage>): TgMessage => ({ ...base, ...fields });

it("takes the largest size of a photo", () => {
	const photo = [
		{ file_id: "small", width: 90, height: 90, file_size: 1000 },
		{ file_id: "large", width: 1280, height: 1280, file_size: 200_000 },
	];
	expect(incomingOf(message({ photo }))).toEqual({
		type: "file",
		file: { kind: "image", fileId: "large", mime: "image/jpeg", name: "photo.jpg" },
		size: 200_000,
	});
});

it("recognises PDFs, image files and text files by type or extension", () => {
	const document = (file_name: string, mime_type?: string) => incomingOf(message({ document: { file_id: "d", file_name, mime_type } }));
	expect(document("rapor.pdf", "application/pdf")).toEqual({
		type: "file",
		file: { kind: "pdf", fileId: "d", mime: "application/pdf", name: "rapor.pdf" },
	});
	expect(incomingOf(message({ document: { file_id: "d", file_name: "a.pdf", file_size: 5 } }))).toMatchObject({ size: 5 });
	expect(document("scan.PDF")).toMatchObject({ type: "file", file: { kind: "pdf" } });
	expect(document("ekran.png", "image/png")).toMatchObject({ type: "file", file: { kind: "image", mime: "image/png" } });
	expect(document("notlar.txt", "text/plain")).toMatchObject({ type: "file", file: { kind: "text", mime: "text/plain" } });
	expect(document("veri.csv", "application/vnd.ms-excel")).toMatchObject({ type: "file", file: { kind: "text" } });
	expect(document("main.py", "application/octet-stream")).toMatchObject({ type: "file", file: { kind: "text" } });
	expect(document("ayar.json", "application/json")).toMatchObject({ type: "file", file: { kind: "text" } });
	expect(document("tablo.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toEqual({ type: "unsupported" });
	expect(document("rapor.docx")).toEqual({ type: "unsupported" });
	expect(document("anim.gif", "image/gif")).toEqual({ type: "unsupported" });
});

it("keeps file names to one clean line", () => {
	expect(incomingOf(message({ document: { file_id: "d", file_name: 'a"b\nc.txt' } }))).toMatchObject({
		file: { name: "a b c.txt" },
	});
	expect(incomingOf(message({ document: { file_id: "d", file_name: "x".repeat(200) + ".txt" } }))).toMatchObject({
		file: { kind: "text", name: "x".repeat(120) },
	});
});

it("recognises voice messages", () => {
	expect(incomingOf(message({ voice: { file_id: "v", duration: 3, mime_type: "audio/ogg" } }))).toEqual({
		type: "voice",
		fileId: "v",
		mime: "audio/ogg",
	});
	expect(incomingOf(message({ voice: { file_id: "v", duration: 3 } }))).toMatchObject({ mime: "audio/ogg" });
});

it("refuses files over the size limits", () => {
	const big = MAX_BYTES.pdf + 1;
	expect(incomingOf(message({ document: { file_id: "d", file_name: "a.pdf", file_size: big } }))).toEqual({
		type: "too_big",
		maxMb: 10,
	});
	expect(incomingOf(message({ photo: [{ file_id: "p", width: 1, height: 1, file_size: MAX_BYTES.image + 1 }] }))).toEqual({
		type: "too_big",
		maxMb: 5,
	});
});

it("tells text, unreadable content and service messages apart", () => {
	expect(incomingOf(message({ text: "merhaba" }))).toEqual({ type: "none" });
	expect(incomingOf(message({ sticker: { file_id: "s" } } as Partial<TgMessage>))).toEqual({ type: "unsupported" });
	expect(incomingOf(message({ forum_topic_created: { name: "x" } } as Partial<TgMessage>))).toEqual({ type: "none" });
});

it("downloads a file through getFile and the file URL", async () => {
	fakes.addFile("abc", new Uint8Array([1, 2, 3]));
	expect(await downloadFile("123456:TEST", "abc", 10)).toEqual(new Uint8Array([1, 2, 3]));
	expect(fakes.telegram("getFile")).toEqual([{ file_id: "abc" }]);
	expect(fakes.downloads()).toEqual(["abc"]);
});

it("throws DownloadError when Telegram refuses the file", async () => {
	await expect(downloadFile("123456:TEST", "missing", 10)).rejects.toBeInstanceOf(DownloadError);
});

it("refuses a download over the limit even when the message gave no size", async () => {
	fakes.addFile("big", new Uint8Array(11));
	await expect(downloadFile("123456:TEST", "big", 10)).rejects.toMatchObject({ reason: "too big" });
});
