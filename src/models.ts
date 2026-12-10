import { isSet, type Env } from "./env";

export type ProviderName = "gemini" | "claude";

export interface ModelInfo {
	id: string;
	provider: ProviderName;
	label: string;
	/** Claude only: ask the API to retry a declined request on its default fallback model. */
	refusalFallback: boolean;
}

type KeyEnv = Pick<Env, "MODELS" | "GEMINI_API_KEY" | "ANTHROPIC_API_KEY" | "DEFAULT_MODEL" | "TITLE_MODEL">;

/** Parses the MODELS setting. Accepts a JSON array or its string form; skips malformed entries. */
export function parseModels(raw: unknown): ModelInfo[] {
	let value = raw;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(value)) return [];
	const models: ModelInfo[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const { id, provider, label, refusalFallback } = item as Record<string, unknown>;
		// Telegram button data holds 64 bytes and the id travels in it as "mdl:<id>".
		if (typeof id !== "string" || id === "" || new TextEncoder().encode(id).length > 60) continue;
		if (provider !== "gemini" && provider !== "claude") continue;
		models.push({
			id,
			provider,
			label: typeof label === "string" && label !== "" ? label : id,
			refusalFallback: refusalFallback === true,
		});
	}
	return models;
}

export function hasKey(env: KeyEnv, provider: ProviderName): boolean {
	return provider === "gemini" ? isSet(env.GEMINI_API_KEY) : isSet(env.ANTHROPIC_API_KEY);
}

/** Models whose provider has an API key configured, in catalog order. */
export function availableModels(env: KeyEnv): ModelInfo[] {
	return parseModels(env.MODELS).filter((model) => hasKey(env, model.provider));
}

/** The wanted model if usable, else DEFAULT_MODEL if usable, else the first usable model. */
export function resolveModel(env: KeyEnv, wantedId?: string | null): ModelInfo | null {
	const models = availableModels(env);
	return (
		models.find((model) => model.id === wantedId) ??
		models.find((model) => model.id === env.DEFAULT_MODEL) ??
		models[0] ??
		null
	);
}

/** The model that turns voice messages into text: the first usable Gemini model (Claude cannot hear). */
export function transcriptionModel(env: KeyEnv): ModelInfo | null {
	return availableModels(env).find((model) => model.provider === "gemini") ?? null;
}

/** The model that writes topic titles: TITLE_MODEL if usable, else the first (cheapest) usable model. */
export function titleModel(env: KeyEnv): ModelInfo | null {
	const models = availableModels(env);
	return models.find((model) => model.id === env.TITLE_MODEL) ?? models[0] ?? null;
}
