import { expect, it } from "vitest";
import { isSet, webSearchOn } from "../src/env";
import { availableModels, transcriptionModel } from "../src/models";

const MODELS = [
	{ id: "g-lite", provider: "gemini", label: "G Lite" },
	{ id: "g-big", provider: "gemini", label: "G Big" },
	{ id: "c-small", provider: "claude", label: "C Small" },
	{ id: "c-big", provider: "claude", label: "C Big", refusalFallback: true },
];
const both = { MODELS, GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" };

it("treats blank, \"none\" and \"-\" keys as missing", () => {
	expect(isSet("abc")).toBe(true);
	for (const empty of [undefined, "", "  ", "none", "NONE", "-"]) expect(isSet(empty)).toBe(false);
	expect(availableModels({ MODELS, GEMINI_API_KEY: "none", ANTHROPIC_API_KEY: "a" }).map((model) => model.id)).toEqual([
		"c-small",
		"c-big",
	]);
});

it("transcribes voice with the first usable Gemini model only", () => {
	expect(transcriptionModel(both)?.id).toBe("g-lite");
	expect(transcriptionModel({ MODELS, ANTHROPIC_API_KEY: "a" })).toBeNull();
});

it("turns internet search off only for WEB_SEARCH=off", () => {
	expect(webSearchOn({})).toBe(true);
	expect(webSearchOn({ WEB_SEARCH: "on" })).toBe(true);
	expect(webSearchOn({ WEB_SEARCH: " OFF " })).toBe(false);
});
