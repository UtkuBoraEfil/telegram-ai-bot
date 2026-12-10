import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { Person, Registry } from "../src/registry";
import { newUserId, testEnv } from "./fakes";

const PASSWORD = "kurulum-sifresi";

/** A Registry of its own for each test (the real one is always called "main"). */
function freshRegistry(): DurableObjectStub<Registry> {
	return testEnv.REGISTRY.getByName(`test-${newUserId()}`);
}

const person = (userId: number, name = "Deniz", lang: "tr" | "en" = "tr"): Person => ({ userId, name, lang });

it("has no owner until someone claims it with the right password", async () => {
	const registry = freshRegistry();
	expect(await registry.statusOf(1)).toBe("unclaimed");
	expect(await registry.claimOwner(person(1), "yanlış")).toBe("wrong");
	expect(await registry.statusOf(1)).toBe("unclaimed");

	expect(await registry.claimOwner(person(1), PASSWORD)).toBe("claimed");
	expect(await registry.statusOf(1)).toBe("owner");
	expect(await registry.statusOf(2)).toBe("unknown");
});

it("cannot be claimed twice, even with the right password", async () => {
	const registry = freshRegistry();
	await registry.claimOwner(person(1), PASSWORD);
	expect(await registry.claimOwner(person(2), PASSWORD)).toBe("taken");
	expect(await registry.statusOf(2)).toBe("unknown");
});

it("locks the password for 15 minutes after five wrong tries in a row", async () => {
	const registry = freshRegistry();
	for (let attempt = 0; attempt < 4; attempt++) expect(await registry.checkPassword("x")).toBe("wrong");
	expect(await registry.checkPassword(PASSWORD)).toBe("ok");

	// The right password reset the count, so it takes five more to lock.
	for (let attempt = 0; attempt < 5; attempt++) expect(await registry.checkPassword("x")).toBe("wrong");
	expect(await registry.checkPassword(PASSWORD)).toBe("locked");
	expect(await registry.claimOwner(person(1), PASSWORD)).toBe("locked");

	// Sixteen minutes later the lock is over.
	await runInDurableObject(registry, async (_instance, state) => {
		state.storage.sql.exec("UPDATE state SET value = ? WHERE key = 'pw_locked_until'", String(Date.now() - 60_000));
	});
	expect(await registry.checkPassword(PASSWORD)).toBe("ok");
});

it("records an access request once and tells who the owner is", async () => {
	const registry = freshRegistry();
	await registry.claimOwner(person(1, "Sahip", "en"), PASSWORD);

	expect(await registry.requestAccess(person(2, "Ayşe"))).toEqual({ created: true, owner: person(1, "Sahip", "en") });
	expect(await registry.statusOf(2)).toBe("pending");
	expect((await registry.requestAccess(person(2, "Ayşe"))).created).toBe(false);
});

it("lets the owner allow, deny and remove people", async () => {
	const registry = freshRegistry();
	await registry.claimOwner(person(1), PASSWORD);
	await registry.requestAccess(person(2, "Ayşe"));
	await registry.requestAccess(person(3, "Bora", "en"));

	expect(await registry.decide(2, true)).toEqual(person(2, "Ayşe"));
	expect(await registry.decide(3, false)).toEqual(person(3, "Bora", "en"));
	expect(await registry.decide(99, true)).toBeNull();
	expect(await registry.statusOf(2)).toBe("allowed");
	expect(await registry.statusOf(3)).toBe("denied");
	expect(await registry.listAllowed()).toEqual([person(2, "Ayşe")]);

	expect(await registry.remove(2)).toEqual(person(2, "Ayşe"));
	expect(await registry.remove(2)).toBeNull();
	expect(await registry.statusOf(2)).toBe("unknown");
	expect(await registry.listAllowed()).toEqual([]);
});
