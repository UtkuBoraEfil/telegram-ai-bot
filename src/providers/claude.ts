import Anthropic from "@anthropic-ai/sdk";
import {
	kindForStatus,
	ProviderError,
	type GenerateRequest,
	type GenerateResult,
	type Provider,
} from "./types";

const MAX_TOKENS = 16000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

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
			content: message.text,
		}));
		const base = {
			model: request.model,
			max_tokens: MAX_TOKENS,
			...(request.system ? { system: request.system } : {}),
			output_config: { effort: request.effort },
			messages,
		};

		try {
			const response = request.refusalFallback
				? await this.client.beta.messages.create({ ...base, betas: [FALLBACK_BETA], fallbacks: "default" })
				: await this.client.messages.create(base);

			if (response.stop_reason === "refusal") throw new ProviderError("refused", "claude refusal");

			let text = "";
			for (const block of response.content) {
				if (block.type === "text") text += block.text;
			}
			if (text.trim() === "") {
				throw new ProviderError("refused", `claude returned no text (stop ${response.stop_reason ?? "unknown"})`);
			}

			return {
				text,
				sources: [],
				usage: {
					inputTokens: response.usage.input_tokens,
					outputTokens: response.usage.output_tokens,
				},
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
