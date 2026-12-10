import Anthropic from "@anthropic-ai/sdk";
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
	type Source,
} from "./types";

const MAX_TOKENS = 16000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const TEXT_FILE_MAX_CHARS = 100_000;
/** Each search adds tens of thousands of input tokens, so one answer may search at most this often. */
const MAX_SEARCHES = 3;
/** A long search can pause the turn; the request is sent again to let it finish, at most this often. */
const MAX_CONTINUES = 2;

type ImageMime = "image/jpeg" | "image/png" | "image/webp";

/** Only the fields this file reads from response blocks; the SDK's own unions differ between beta and stable. */
interface Block {
	type: string;
	text?: string;
	citations?: { type?: string; url?: string; title?: string }[] | null;
	content?: unknown;
}

function userContent(message: ChatMessage): Anthropic.MessageParam["content"] {
	const files = message.attachments ?? [];
	if (files.length === 0) return message.text;
	const blocks: Anthropic.ContentBlockParam[] = files.map((file): Anthropic.ContentBlockParam => {
		if (file.kind === "image") {
			return { type: "image", source: { type: "base64", media_type: file.mime as ImageMime, data: base64(file.data) } };
		}
		if (file.kind === "pdf") {
			return { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64(file.data) } };
		}
		return {
			type: "document",
			title: file.name,
			source: { type: "text", media_type: "text/plain", data: fileText(file, TEXT_FILE_MAX_CHARS) },
		};
	});
	// Files first, then the question: Claude answers best about documents placed before the request.
	if (message.text !== "") blocks.push({ type: "text", text: message.text });
	return blocks;
}

/** Cited pages first; if the answer cites nothing, the top search results. */
function sourcesOf(blocks: Block[]): Source[] {
	const cited: Source[] = blocks
		.filter((block) => block.type === "text")
		.flatMap((block) => block.citations ?? [])
		.filter((citation) => citation.type === "web_search_result_location" && citation.url)
		.map((citation) => ({ title: citation.title ?? "", url: citation.url ?? "" }));
	if (cited.length > 0) return uniqueSources(cited);
	const results = blocks
		.filter((block) => block.type === "web_search_tool_result" && Array.isArray(block.content))
		.flatMap((block) => block.content as { type?: string; url?: string; title?: string }[])
		.filter((result) => result.type === "web_search_result" && result.url)
		.map((result) => ({ title: result.title ?? "", url: result.url ?? "" }));
	return uniqueSources(results, 3);
}

export class ClaudeProvider implements Provider {
	private readonly client: Anthropic;

	constructor(apiKey: string, workspaceId?: string) {
		this.client = new Anthropic({
			apiKey,
			// Retrying is done by the caller, which keeps the user informed while it waits.
			maxRetries: 0,
			...(workspaceId ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {}),
		});
	}

	async generate(request: GenerateRequest): Promise<GenerateResult> {
		const messages: Anthropic.MessageParam[] = request.messages.map((message) => ({
			role: message.role,
			content: message.role === "user" ? userContent(message) : message.text,
		}));
		const tools: Anthropic.ToolUnion[] = request.webSearch
			? [{ type: "web_search_20260318", name: "web_search", max_uses: MAX_SEARCHES }]
			: [];

		try {
			const blocks: Block[] = [];
			let inputTokens = 0;
			let outputTokens = 0;
			// The server-side search runs in a container; a paused turn carries on in the same one.
			let container: string | undefined;
			for (let round = 0; ; round++) {
				const base = {
					model: request.model,
					max_tokens: MAX_TOKENS,
					...(request.system ? { system: request.system } : {}),
					output_config: { effort: request.effort },
					...(tools.length > 0 ? { tools } : {}),
					...(container ? { container } : {}),
					messages,
				};
				const response = request.refusalFallback
					? await this.client.beta.messages.create({
							...base,
							messages: base.messages as Anthropic.Beta.BetaMessageParam[],
							tools: base.tools as Anthropic.Beta.BetaToolUnion[] | undefined,
							betas: [FALLBACK_BETA],
							fallbacks: "default",
						})
					: await this.client.messages.create(base);

				if (response.stop_reason === "refusal") throw new ProviderError("refused", "claude refusal");
				inputTokens += response.usage.input_tokens;
				outputTokens += response.usage.output_tokens;
				blocks.push(...(response.content as Block[]));
				container = response.container?.id ?? container;
				if (response.stop_reason !== "pause_turn" || round === MAX_CONTINUES) break;
				// The server paused a long search: send its work back so it can carry on where it stopped.
				messages.push({ role: "assistant", content: response.content as Anthropic.ContentBlockParam[] });
			}

			const text = blocks
				.filter((block) => block.type === "text")
				.map((block) => block.text ?? "")
				.join("");
			if (text.trim() === "") throw new ProviderError("refused", "claude returned no text");

			return {
				text,
				sources: request.webSearch ? sourcesOf(blocks) : [],
				usage: { inputTokens, outputTokens },
			};
		} catch (error) {
			if (error instanceof ProviderError) throw error;
			// Branch on the HTTP status only; error messages are for people and can change.
			if (error instanceof Anthropic.APIError) {
				throw new ProviderError(kindForStatus(error.status), `claude http ${error.status ?? "none"}`);
			}
			throw new ProviderError("unknown", "claude client error");
		}
	}
}
