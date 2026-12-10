import { expect, it } from "vitest";
import { availableModels, parseModels, resolveModel, titleModel } from "../src/models";

const MODELS = [
	{ id: "g-lite", provider: "gemini", label: "G Lite" },
	{ id: "g-big", provider: "gemini", label: "G Big" },
	{ id: "c-small", provider: "claude", label: "C Small" },
	{ id: "c-big", provider: "claude", label: "C Big", refusalFallback: true },
];
const both = { MODELS, GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" };

it("parses an array and its JSON string form alike", () => {
	expect(parseModels(MODELS)).toHaveLength(4);
	expect(parseModels(JSON.stringify(MODELS))).toEqual(parseModels(MODELS));
	expect(parseModels(MODELS)[3]).toEqual({ id: "c-big", provider: "claude", label: "C Big", refusalFallback: true });
	expect(parseModels(MODELS)[0]?.refusalFallback).toBe(false);
});

it("skips malformed entries instead of failing", () => {
	expect(parseModels("not json")).toEqual([]);
	expect(parseModels({ id: "x" })).toEqual([]);
	expect(
		parseModels([null, { id: "", provider: "gemini" }, { id: "x", provider: "other" }, { id: "y".repeat(61), provider: "gemini" }]),
	).toEqual([]);
	expect(parseModels([{ id: "no-label", provider: "claude" }])[0]?.label).toBe("no-label");
});

it("offers only models whose provider has a key", () => {
	expect(availableModels({ MODELS, GEMINI_API_KEY: "g" }).map((model) => model.id)).toEqual(["g-lite", "g-big"]);
	expect(availableModels({ MODELS, ANTHROPIC_API_KEY: "a" }).map((model) => model.id)).toEqual(["c-small", "c-big"]);
	expect(availableModels({ MODELS })).toEqual([]);
});

it("resolves the wanted model, then DEFAULT_MODEL, then the first usable one", () => {
	expect(resolveModel(both, "c-big")?.id).toBe("c-big");
	expect(resolveModel({ ...both, DEFAULT_MODEL: "g-big" }, "gone")?.id).toBe("g-big");
	expect(resolveModel({ ...both, DEFAULT_MODEL: "" }, null)?.id).toBe("g-lite");
	expect(resolveModel({ MODELS, ANTHROPIC_API_KEY: "a" }, "g-lite")?.id).toBe("c-small");
	expect(resolveModel({ MODELS }, "g-lite")).toBeNull();
});

it("picks TITLE_MODEL when usable, else the first usable model", () => {
	expect(titleModel({ ...both, TITLE_MODEL: "c-small" })?.id).toBe("c-small");
	expect(titleModel({ ...both, TITLE_MODEL: "gone" })?.id).toBe("g-lite");
	expect(titleModel({ MODELS })).toBeNull();
});
