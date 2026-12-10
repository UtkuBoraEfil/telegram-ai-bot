import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import type { Lang } from "./i18n";
import { secretMatches } from "./telegram";

export type AccessStatus = "unclaimed" | "owner" | "allowed" | "pending" | "denied" | "unknown";
export type PasswordResult = "ok" | "wrong" | "locked";
export type ClaimResult = "claimed" | "wrong" | "locked" | "taken";

export interface Person {
	userId: number;
	name: string;
	lang: Lang;
}

/** The Registry is a singleton: every caller asks for the instance with this name. */
export const REGISTRY_NAME = "main";

const MAX_WRONG_PASSWORDS = 5;
const LOCK_MS = 15 * 60 * 1000;

type UserRow = { user_id: number; name: string; lang: string; status: string };

function toPerson(row: UserRow): Person {
	return { userId: row.user_id, name: row.name, lang: row.lang === "tr" ? "tr" : "en" };
}

/** Single instance (name "main"): who owns this installation and who may use it. */
export class Registry extends DurableObject<Env> {
	private readonly sql: SqlStorage;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS users (
				user_id INTEGER PRIMARY KEY,
				name TEXT NOT NULL,
				lang TEXT NOT NULL,
				status TEXT NOT NULL,
				decided_at INTEGER
			)`,
		);
	}

	private getState(key: string): string | null {
		const rows = this.sql.exec<{ value: string }>("SELECT value FROM state WHERE key = ?", key).toArray();
		return rows[0]?.value ?? null;
	}

	private setState(key: string, value: string): void {
		this.sql.exec(
			"INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
			key,
			value,
		);
	}

	private getUser(userId: number): UserRow | null {
		const rows = this.sql
			.exec<UserRow>("SELECT user_id, name, lang, status FROM users WHERE user_id = ?", userId)
			.toArray();
		return rows[0] ?? null;
	}

	private owner(): Person | null {
		const id = this.getState("owner_id");
		if (id === null) return null;
		return {
			userId: Number(id),
			name: this.getState("owner_name") ?? "",
			lang: this.getState("owner_lang") === "tr" ? "tr" : "en",
		};
	}

	async statusOf(userId: number): Promise<AccessStatus> {
		const owner = this.owner();
		if (!owner) return "unclaimed";
		if (owner.userId === userId) return "owner";
		const status = this.getUser(userId)?.status;
		return status === "allowed" || status === "pending" || status === "denied" ? status : "unknown";
	}

	/** Checks the setup password. Five wrong tries in a row lock it for 15 minutes, for the page and the chat alike. */
	async checkPassword(password: string): Promise<PasswordResult> {
		const now = Date.now();
		if (now < Number(this.getState("pw_locked_until") ?? "0")) return "locked";
		if (await secretMatches(password, this.env.SETUP_PASSWORD)) {
			this.setState("pw_fails", "0");
			return "ok";
		}
		const fails = Number(this.getState("pw_fails") ?? "0") + 1;
		if (fails >= MAX_WRONG_PASSWORDS) {
			this.setState("pw_fails", "0");
			this.setState("pw_locked_until", String(now + LOCK_MS));
		} else {
			this.setState("pw_fails", String(fails));
		}
		return "wrong";
	}

	/** Makes this person the owner if there is none yet and the password is right. */
	async claimOwner(person: Person, password: string): Promise<ClaimResult> {
		if (this.owner()) return "taken";
		const result = await this.checkPassword(password);
		if (result !== "ok") return result;
		this.setState("owner_id", String(person.userId));
		this.setState("owner_name", person.name);
		this.setState("owner_lang", person.lang);
		return "claimed";
	}

	/** Records an access request. `created` is false if this person had already asked. */
	async requestAccess(person: Person): Promise<{ created: boolean; owner: Person | null }> {
		const cursor = this.sql.exec(
			"INSERT OR IGNORE INTO users (user_id, name, lang, status) VALUES (?, ?, ?, 'pending')",
			person.userId,
			person.name,
			person.lang,
		);
		return { created: cursor.rowsWritten > 0, owner: this.owner() };
	}

	/** The owner's answer to an access request. Null if that person never asked. */
	async decide(userId: number, allow: boolean): Promise<Person | null> {
		const user = this.getUser(userId);
		if (!user) return null;
		this.sql.exec(
			"UPDATE users SET status = ?, decided_at = ? WHERE user_id = ?",
			allow ? "allowed" : "denied",
			Date.now(),
			userId,
		);
		return toPerson(user);
	}

	async listAllowed(): Promise<Person[]> {
		return this.sql
			.exec<UserRow>("SELECT user_id, name, lang, status FROM users WHERE status = 'allowed' ORDER BY name")
			.toArray()
			.map(toPerson);
	}

	/** Forgets a person entirely; if they write again they can ask for access again. */
	async remove(userId: number): Promise<Person | null> {
		const user = this.getUser(userId);
		if (!user) return null;
		this.sql.exec("DELETE FROM users WHERE user_id = ?", userId);
		return toPerson(user);
	}
}
