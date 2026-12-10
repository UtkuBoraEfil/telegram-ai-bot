import { isSet, type Env } from "../env";
import type { ProviderName } from "../models";
import { ClaudeProvider } from "./claude";
import { GeminiProvider } from "./gemini";
import type { Provider } from "./types";

export function providerFor(env: Env, name: ProviderName): Provider {
	if (name === "gemini") return new GeminiProvider(env.GEMINI_API_KEY ?? "");
	return new ClaudeProvider(env.ANTHROPIC_API_KEY ?? "", isSet(env.ANTHROPIC_WORKSPACE_ID) ? env.ANTHROPIC_WORKSPACE_ID : undefined);
}
