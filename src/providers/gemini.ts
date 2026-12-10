import {
	kindForStatus,
	ProviderError,
	type GenerateRequest,
	type GenerateResult,
	type Provider,
	type ProviderErrorKind,
} from "./types";

const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const API_REVISION = "2026-05-20";

interface Interaction {
	status?: string;
	steps?: { type: string; content?: { type: string; text?: string }[] }[];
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

export class GeminiProvider implements Provider {
	constructor(private readonly apiKey: string) {}

	async generate(request: GenerateRequest): Promise<GenerateResult> {
		// Stateless multi-turn: the whole history is sent as steps and nothing is stored on Google's side.
		const input = request.messages.map((message) =>
			message.role === "user"
				? { type: "user_input", content: message.text }
				: { type: "model_output", content: [{ type: "text", text: message.text }] },
		);

		let response: Response;
		try {
			response = await fetch(INTERACTIONS_URL, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-goog-api-key": this.apiKey,
					"Api-Revision": API_REVISION,
				},
				body: JSON.stringify({
					model: request.model,
					store: false,
					...(request.system ? { system_instruction: request.system } : {}),
					generation_config: { thinking_level: request.effort },
					input,
				}),
			});
		} catch {
			throw new ProviderError("overloaded", "gemini unreachable");
		}

		const body: unknown = await response.json().catch(() => null);
		if (!response.ok) throw new ProviderError(errorKind(response.status, body), `gemini http ${response.status}`);

		const interaction = (body ?? {}) as Interaction;
		const text = (interaction.steps ?? [])
			.filter((step) => step.type === "model_output")
			.flatMap((step) => step.content ?? [])
			.filter((part) => part.type === "text")
			.map((part) => part.text ?? "")
			.join("");
		if (text.trim() === "") {
			throw new ProviderError("refused", `gemini returned no text (status ${interaction.status ?? "unknown"})`);
		}

		return {
			text,
			usage: {
				inputTokens: interaction.usage?.total_input_tokens ?? 0,
				outputTokens: interaction.usage?.total_output_tokens ?? 0,
			},
		};
	}
}
