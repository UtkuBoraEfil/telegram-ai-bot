import type { Attachment, ChatMessage } from "./providers/types";
import type { StoredMessage } from "./store";
import { callTelegram, hasContent, type TgMessage } from "./telegram";

export type FileKind = "image" | "pdf" | "text";

/** A file a user sent, as remembered in the history: only Telegram's reference, never the content. */
export interface FileRef {
	kind: FileKind;
	fileId: string;
	mime: string;
	name: string;
}

/** What a message carries besides text. */
export type Incoming =
	| { type: "none" }
	| { type: "file"; file: FileRef; size?: number }
	| { type: "voice"; fileId: string; mime: string }
	| { type: "unsupported" }
	| { type: "too_big"; maxMb: number };

const MB = 1024 * 1024;

/**
 * Size limits. Telegram lets bots download at most 20 MB. Images stay under Claude's 5 MB image
 * limit; PDFs are kept to 10 MB so that encoding them stays well inside the Workers CPU budget.
 * Base64 makes data a third larger, so 14 MB keeps a request under Gemini's 20 MB limit.
 */
export const MAX_BYTES: Record<FileKind | "voice", number> = {
	image: 5 * MB,
	pdf: 10 * MB,
	text: 1 * MB,
	voice: 14 * MB,
};

/** A text file is cut to this many characters before it goes to the model. */
export const TEXT_MAX_CHARS = 100_000;

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const TEXT_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/x-yaml",
	"application/yaml",
	"application/javascript",
	"application/x-sh",
	"application/sql",
]);

const TEXT_EXTENSIONS = new Set(
	"txt md markdown csv tsv json xml yaml yml toml ini log html htm css js mjs ts tsx jsx py java kt c h cpp hpp cs go rs rb php swift sh sql r tex".split(
		" ",
	),
);

/** A file name as it may appear in a prompt: one line, no quotes, at most 120 characters. */
export function cleanName(name: string | undefined): string {
	const cleaned = (name ?? "").replace(/[\u0000-\u001f\u007f"`]/g, " ").trim().slice(0, 120);
	return cleaned === "" ? "file" : cleaned;
}

function extensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export const mbOf = (bytes: number): number => Math.round(bytes / MB);

function sized(size: number | undefined, limit: number, ok: Incoming): Incoming {
	if (size !== undefined && size > limit) return { type: "too_big", maxMb: mbOf(limit) };
	return ok.type === "file" && size !== undefined ? { ...ok, size } : ok;
}

/** Works out what kind of file a message carries, without downloading anything. */
export function incomingOf(message: TgMessage): Incoming {
	if (message.photo && message.photo.length > 0) {
		// Telegram lists the sizes smallest first; the last one is the full picture.
		const photo = message.photo[message.photo.length - 1];
		if (!photo) return { type: "none" };
		return sized(photo.file_size, MAX_BYTES.image, {
			type: "file",
			file: { kind: "image", fileId: photo.file_id, mime: "image/jpeg", name: "photo.jpg" },
		});
	}

	if (message.voice) {
		return sized(message.voice.file_size, MAX_BYTES.voice, {
			type: "voice",
			fileId: message.voice.file_id,
			mime: message.voice.mime_type ?? "audio/ogg",
		});
	}

	const document = message.document;
	if (!document) {
		// Stickers, videos, locations and the like: something a person sent that the bot cannot read.
		return message.text === undefined && hasContent(message) ? { type: "unsupported" } : { type: "none" };
	}

	const name = cleanName(document.file_name);
	const mime = (document.mime_type ?? "").toLowerCase();
	const extension = extensionOf(document.file_name ?? "");
	if (mime === "application/pdf" || extension === "pdf") {
		return sized(document.file_size, MAX_BYTES.pdf, {
			type: "file",
			file: { kind: "pdf", fileId: document.file_id, mime: "application/pdf", name },
		});
	}
	if (IMAGE_TYPES.has(mime)) {
		return sized(document.file_size, MAX_BYTES.image, {
			type: "file",
			file: { kind: "image", fileId: document.file_id, mime, name },
		});
	}
	if (mime.startsWith("text/") || TEXT_TYPES.has(mime) || TEXT_EXTENSIONS.has(extension)) {
		return sized(document.file_size, MAX_BYTES.text, {
			type: "file",
			file: { kind: "text", fileId: document.file_id, mime: "text/plain", name },
		});
	}
	return { type: "unsupported" };
}

/** Thrown when Telegram will not hand over a file. */
export class DownloadError extends Error {
	constructor(readonly reason: string) {
		super(`download failed: ${reason}`);
		this.name = "DownloadError";
	}
}

/**
 * Downloads a file the user sent, refusing anything over `maxBytes` (the size Telegram reported in
 * the message can be missing, so the real size is checked here too). The file URL holds the bot
 * token, so it is never logged or passed on.
 */
export async function downloadFile(token: string, fileId: string, maxBytes: number): Promise<Uint8Array> {
	let file: { file_path?: string; file_size?: number };
	try {
		file = await callTelegram<{ file_path?: string; file_size?: number }>(token, "getFile", { file_id: fileId });
	} catch {
		throw new DownloadError("getFile refused");
	}
	if (file.file_size !== undefined && file.file_size > maxBytes) throw new DownloadError("too big");
	const path = file.file_path;
	if (!path) throw new DownloadError("no file path");

	let response: Response;
	try {
		response = await fetch(`https://api.telegram.org/file/bot${token}/${path}`);
	} catch {
		throw new DownloadError("network");
	}
	if (!response.ok) throw new DownloadError(`http ${response.status}`);
	if (Number(response.headers.get("content-length") ?? 0) > maxBytes) throw new DownloadError("too big");
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > maxBytes) throw new DownloadError("too big");
	return bytes;
}

/** How many files of the conversation go to the model with each question; older ones become a short note. */
export const FILES_KEPT = 3;
/** All files of one request together stay under this (Gemini's request limit, after base64). */
export const MAX_TOTAL_BYTES = 14 * MB;
/** Files in messages older than this many are not sent again: each one costs tokens on every question. */
export const FILES_RECENT_MESSAGES = 10;

/**
 * Turns stored messages into what the model gets: the files of the newest message, and of the last
 * FILES_RECENT_MESSAGES messages up to FILES_KEPT files in all, are downloaded again; the rest are
 * mentioned by name. A file of the newest message that cannot be downloaded throws DownloadError
 * (reason "total too big" when its files together go over MAX_TOTAL_BYTES); an older one becomes a note.
 */
export async function loadFiles(token: string, stored: StoredMessage[]): Promise<ChatMessage[]> {
	const result: ChatMessage[] = stored.map((message) => ({ role: message.role, text: message.text }));
	let kept = 0;
	let bytes = 0;
	for (let index = stored.length - 1; index >= 0; index--) {
		const files = stored[index]?.files ?? [];
		const target = result[index];
		if (files.length === 0 || !target) continue;
		const isNewest = index === stored.length - 1;
		const isRecent = index >= stored.length - FILES_RECENT_MESSAGES;
		const attachments: Attachment[] = [];
		const notes: string[] = [];
		for (const file of files) {
			if (!isNewest && (!isRecent || kept >= FILES_KEPT || bytes >= MAX_TOTAL_BYTES)) {
				notes.push(`[Earlier file "${file.name}" is no longer attached.]`);
				continue;
			}
			// Counted before downloading, so failed downloads use up the allowance too.
			kept++;
			try {
				const data = await downloadFile(token, file.fileId, MAX_BYTES[file.kind]);
				if (bytes + data.byteLength > MAX_TOTAL_BYTES) {
					if (isNewest) throw new DownloadError("total too big");
					notes.push(`[Earlier file "${file.name}" is no longer attached.]`);
					continue;
				}
				bytes += data.byteLength;
				attachments.push({ kind: file.kind, mime: file.mime, name: file.name, data });
			} catch (error) {
				if (isNewest || !(error instanceof DownloadError)) throw error;
				notes.push(`[File "${file.name}" could not be loaded again.]`);
			}
		}
		if (attachments.length > 0) target.attachments = attachments;
		if (notes.length > 0) target.text = [target.text, ...notes].filter((part) => part !== "").join("\n");
	}
	return result;
}
