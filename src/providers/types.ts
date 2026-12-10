export interface ChatMessage {
	role: "user" | "assistant";
	text: string;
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
}

export interface GenerateResult {
	text: string;
	usage: { inputTokens: number; outputTokens: number };
}

export interface Provider {
	generate(request: GenerateRequest): Promise<GenerateResult>;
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
