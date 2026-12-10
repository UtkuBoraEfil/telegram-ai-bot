import type { Registry } from "./registry";
import type { UserBot } from "./user-bot";

export interface Env {
	USER_BOT: DurableObjectNamespace<UserBot>;
	REGISTRY: DurableObjectNamespace<Registry>;
	TELEGRAM_BOT_TOKEN: string;
	SETUP_PASSWORD: string;
	GEMINI_API_KEY?: string;
	ANTHROPIC_API_KEY?: string;
	ANTHROPIC_WORKSPACE_ID?: string;
	MODELS: unknown;
	DEFAULT_MODEL?: string;
	TITLE_MODEL?: string;
	HISTORY_MAX_MESSAGES?: string;
	DAILY_MESSAGE_LIMIT?: string;
	THINKING_EFFORT?: string;
	RETENTION_DAYS?: string;
}

/** Reads a non-negative integer setting; falls back when missing or malformed. */
export function intSetting(value: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
