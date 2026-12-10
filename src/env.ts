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
	WEB_SEARCH?: string;
}

/**
 * True if a secret or setting has a real value. "none" and "-" count as empty, so that someone
 * without, say, a Claude key can still fill in a form that does not accept blank fields.
 */
export function isSet(value: string | undefined): value is string {
	const normalised = (value ?? "").trim().toLowerCase();
	return normalised !== "" && normalised !== "none" && normalised !== "-";
}

/** Internet search is on unless WEB_SEARCH is "off". */
export function webSearchOn(env: Pick<Env, "WEB_SEARCH">): boolean {
	return (env.WEB_SEARCH ?? "").trim().toLowerCase() !== "off";
}

/** Reads a non-negative integer setting; falls back when missing or malformed. */
export function intSetting(value: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
