import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				bindings: {
					TELEGRAM_BOT_TOKEN: "123456:TEST",
					SETUP_PASSWORD: "kurulum-sifresi",
					GEMINI_API_KEY: "gemini-test",
					ANTHROPIC_API_KEY: "sk-ant-test",
				},
			},
		}),
	],
});
