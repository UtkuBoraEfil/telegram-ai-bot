import {
	base64,
	fileText,
	kindForStatus,
	ProviderError,
	uniqueSources,
	type ChatMessage,
	type GenerateRequest,
	type GenerateResult,
	type Provider,
	type ProviderErrorKind,
	type Source,
} from "./types";

const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const API_REVISION = "2026-05-20";
const TEXT_FILE_MAX_CHARS = 100_000;

/** After a search request is refused, requests go without the tool for this long. */
const SEARCH_RETRY_MS = 15 * 60 * 1000;
let searchUnavailableUntil = 0;

/** For tests: forget that the key could not search. */
export function forgetSearchUnavailable(): void {
	searchUnavailableUntil = 0;
}

const TRANSCRIBE_PROMPT =
	"Transcribe this voice message exactly, in the language it is spoken. Output only the transcript, nothing else.";

interface Annotation {
	type?: string;
	url?: string;
	title?: string;
}

interface Interaction {
	status?: string;
	steps?: { type: string; content?: { type: string; text?: string; annotations?: Annotation[] }[] }[];
	usage?: { total_input_tokens?: number; total_output_tokens?: number };
}

interface GeminiErrorBody {
	error?: { details?: { reason?: string }[] };
}

/** An invalid key comes back as 400 with reason API_KEY_INVALID, sometimes wrapped in an array. */
function errorKind(status: number, body: unknown): ProviderErrorKind {
	const first = (Array.isArray(body) ? body[0] : body) as GeminiErrorBody | null;
	const invalidKey = first?.error?.details?.some((detail) => detail.reason === "API_KEY_INVALID");
	return invalidKey ? "auth" : kindForStatus(status);
}

/** A user turn: plain text, or the files followed by the text. */
function userContent(message: ChatMessage): unknown {
	const files = message.attachments ?? [];
	if (files.length === 0) return message.text;
	const parts: unknown[] = files.map((file) => {
		if (file.kind === "image") return { type: "image", data: base64(file.data), mime_type: file.mime };
		if (file.kind === "pdf") return { type: "document", data: base64(file.data), mime_type: "application/pdf" };
		return { type: "text", text: `File "${file.name}":\n\n${fileText(file, TEXT_FILE_MAX_CHARS)}` };
	});
	if (message.text !== "") parts.push({ type: "text", text: message.text });
	return parts;
}

export class GeminiProvider implements Provider {
	constructor(private readonly apiKey: string) {}

	private async post(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
		let response: Response;
		try {
			response = await fetch(INTERACTIONS_URL, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-goog-api-key": this.apiKey,
					"Api-Revision": API_REVISION,
				},
				body: JSON.stringify(body),
			});
		} catch {
			throw new ProviderError("overloaded", "gemini unreachable");
		}
		return { status: response.status, body: await response.json().catch(() => null) };
	}

	async generate(request: GenerateRequest): Promise<GenerateResult> {
		// Stateless multi-turn: the whole history is sent as steps and nothing is stored on Google's side.
		const input = request.messages.map((message) =>
			message.role === "user"
				? { type: "user_input", content: userContent(message) }
				: { type: "model_output", content: [{ type: "text", text: message.text }] },
		);
		const body: Record<string, unknown> = {
			model: request.model,
			store: false,
			...(request.system ? { system_instruction: request.system } : {}),
			generation_config: { thinking_level: request.effort },
			input,
		};

		const search = request.webSearch === true && Date.now() >= searchUnavailableUntil;
		let result = await this.post(search ? { ...body, tools: [{ type: "google_search" }] } : body);
		if (search && result.status === 429) {
			// The free tier answers search requests with 429 while plain requests still work: answer without
			// search, and do not try again for a while.
			searchUnavailableUntil = Date.now() + SEARCH_RETRY_MS;
			console.log(JSON.stringify({ event: "search_unavailable", provider: "gemini" }));
			result = await this.post(body);
		}
		if (result.status < 200 || result.status >= 300) {
			throw new ProviderError(errorKind(result.status, result.body), `gemini http ${result.status}`);
		}

		const interaction = (result.body ?? {}) as Interaction;
		const parts = (interaction.steps ?? [])
			.filter((step) => step.type === "model_output")
			.flatMap((step) => step.content ?? [])
			.filter((part) => part.type === "text");
		const text = parts.map((part) => part.text ?? "").join("");
		if (text.trim() === "") {
			throw new ProviderError("refused", `gemini returned no text (status ${interaction.status ?? "unknown"})`);
		}
		const sources: Source[] = parts
			.flatMap((part) => part.annotations ?? [])
			.filter((annotation) => annotation.type === "url_citation" && annotation.url)
			.map((annotation) => ({ title: annotation.title ?? "", url: annotation.url ?? "" }));

		return {
			text,
			sources: uniqueSources(sources),
			usage: {
				inputTokens: interaction.usage?.total_input_tokens ?? 0,
				outputTokens: interaction.usage?.total_output_tokens ?? 0,
			},
		};
	}

	async transcribe(model: string, audio: { mime: string; data: Uint8Array }): Promise<string> {
		const result = await this.post({
			model,
			store: false,
			generation_config: { thinking_level: "low" },
			input: [
				{
					type: "user_input",
					content: [
						{ type: "text", text: TRANSCRIBE_PROMPT },
						{ type: "audio", data: base64(audio.data), mime_type: audio.mime },
					],
				},
			],
		});
		if (result.status < 200 || result.status >= 300) {
			throw new ProviderError(errorKind(result.status, result.body), `gemini transcribe http ${result.status}`);
		}
		const text = ((result.body ?? {}) as Interaction).steps
			?.filter((step) => step.type === "model_output")
			.flatMap((step) => step.content ?? [])
			.map((part) => part.text ?? "")
			.join("")
			.trim();
		if (!text) throw new ProviderError("refused", "gemini returned no transcript");
		return text;
	}
}
