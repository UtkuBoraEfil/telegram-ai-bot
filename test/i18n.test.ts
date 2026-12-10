import { expect, it } from "vitest";
import { langFor, t } from "../src/i18n";

it("chooses Turkish for tr language codes and English otherwise", () => {
	expect(langFor("tr")).toBe("tr");
	expect(langFor("tr-TR")).toBe("tr");
	expect(langFor("TR")).toBe("tr");
	expect(langFor("en")).toBe("en");
	expect(langFor("de")).toBe("en");
	expect(langFor(undefined)).toBe("en");
});

it("returns the string in the asked language", () => {
	expect(t("tr", "deleted_thread")).toBe("Bu sohbetin saklanan geçmişi silindi.");
	expect(t("en", "deleted_thread")).toBe("This chat's stored history was deleted.");
});

it("fills placeholders and leaves unknown ones alone", () => {
	expect(t("en", "model_set", { model: "Claude Opus" })).toBe("Model: Claude Opus");
	expect(t("tr", "limit_reached", { limit: 200 })).toContain("(200)");
	expect(t("en", "model_set")).toBe("Model: {model}");
});
