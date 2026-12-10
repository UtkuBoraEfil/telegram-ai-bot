/** A downloaded file that goes to the model with a user message. */
export interface Attachment {
	kind: "image" | "pdf" | "text";
	/** "image/jpeg", "image/png", "image/webp", "application/pdf" or "text/plain". */
	mime: string;
	/** The file name the user sent, or "photo.jpg". */
	name: string;
	/** The file's bytes; UTF-8 for text files. */
	data: Uint8Array;
}

export interface ChatMessage {
	role: "user" | "assistant";
	text: string;
	/** Files sent with a user message. */
	attachments?: Attachment[];
}

/** A web page the answer drew on. */
export interface Source {
	title: string;
	url: string;
}

/** Base64 of some bytes, with the runtime's native encoder (cheap on CPU even for large files). */
export function base64(bytes: Uint8Array): string {
	return (bytes as Uint8Array & { toBase64(): string }).toBase64();
}

/** The text of a text file, cut to `maxChars`. */
export function fileText(attachment: Attachment, maxChars: number): string {
	const text = new TextDecoder().decode(attachment.data);
	return text.length > maxChars ? `${text.slice(0, maxChars)}\n[…cut]` : text;
}

/** Keeps the first occurrence of each URL, up to `limit` sources. */
export function uniqueSources(sources: Source[], limit = 5): Source[] {
	const seen = new Set<string>();
	const unique: Source[] = [];
	for (const source of sources) {
		if (!source.url || seen.has(source.url)) continue;
		seen.add(source.url);
		unique.push({ title: source.title || source.url, url: source.url });
		if (unique.length === limit) break;
	}
	return unique;
}

export type Effort = "low" | "medium" | "high";

export function parseEffort(value: string | undefined): Effort {
	return value === "medium" || value === "high" ? value : "low";
}

export interface GenerateRequest {
	model: string;
	/** System instructions; empty string for none. */
	system: string;
	/** Conversation so far, oldest first. The first message must be from the user. */
	messages: ChatMessage[];
	effort: Effort;
	/** Claude only: retry a declined request on the API's default fallback model. */
	refusalFallback?: boolean;
	/** Let the model search the internet. */
	webSearch?: boolean;
}

export interface GenerateResult {
	text: string;
	/** Web pages the answer drew on; empty when there was no search. */
	sources: Source[];
	usage: { inputTokens: number; outputTokens: number };
}

export interface Provider {
	generate(request: GenerateRequest): Promise<GenerateResult>;
	/** Turns a voice message into text. Only Gemini can. */
	transcribe?(model: string, audio: { mime: string; data: Uint8Array }): Promise<string>;
}

export type ProviderErrorKind =
	| "overloaded"
	| "rate_limited"
	| "auth"
	| "no_credit"
	| "refused"
	| "bad_request"
	| "unknown";

/** The only error providers throw. `detail` is for logs and never contains message content. */
export class ProviderError extends Error {
	constructor(
		readonly kind: ProviderErrorKind,
		readonly detail: string,
	) {
		super(`${kind}: ${detail}`);
		this.name = "ProviderError";
	}
}

/** Shared HTTP status mapping. `undefined` means the request never got an answer. */
export function kindForStatus(status: number | undefined): ProviderErrorKind {
	if (status === undefined) return "overloaded";
	if (status === 401 || status === 403) return "auth";
	if (status === 402) return "no_credit";
	if (status === 429) return "rate_limited";
	if (status >= 500) return "overloaded";
	if (status >= 400) return "bad_request";
	return "unknown";
}
