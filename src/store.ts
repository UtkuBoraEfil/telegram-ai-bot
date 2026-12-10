import type { FileRef } from "./attachments";
import type { ChatMessage } from "./providers/types";

/** A message as stored: the files are Telegram references, downloaded again when needed. */
export interface StoredMessage {
	role: ChatMessage["role"];
	text: string;
	files?: FileRef[];
}

export interface Job {
	updateId: number;
	payload: string;
	attempts: number;
}

export interface Conversation {
	threadId: number;
	title: string | null;
	titleSet: boolean;
	modelId: string;
	updatedAt: number;
}

const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS inbox (
		update_id INTEGER PRIMARY KEY,
		payload TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		received_at INTEGER NOT NULL,
		done_at INTEGER
	)`,
	`CREATE TABLE IF NOT EXISTS conversations (
		thread_id INTEGER PRIMARY KEY,
		title TEXT,
		title_set INTEGER NOT NULL DEFAULT 0,
		model_id TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS messages (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		thread_id INTEGER NOT NULL,
		role TEXT NOT NULL,
		text TEXT NOT NULL,
		attachments TEXT,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS messages_by_thread ON messages (thread_id, id)`,
	`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, count INTEGER NOT NULL)`,
];

type ConversationRow = {
	thread_id: number;
	title: string | null;
	title_set: number;
	model_id: string;
	updated_at: number;
};

/** All SQL of one user's Durable Object. Times are milliseconds since the epoch. */
export class UserStore {
	constructor(private readonly sql: SqlStorage) {
		for (const statement of SCHEMA) this.sql.exec(statement);
	}

	// ---- inbox ----

	/** Adds an update to the inbox. Returns false if this update_id was seen before, finished or not. */
	enqueue(updateId: number, payload: string, now: number): boolean {
		const cursor = this.sql.exec(
			"INSERT OR IGNORE INTO inbox (update_id, payload, received_at) VALUES (?, ?, ?)",
			updateId,
			payload,
			now,
		);
		return cursor.rowsWritten > 0;
	}

	/** The unfinished update with the lowest update_id, or null when nothing is waiting. */
	nextJob(): Job | null {
		const rows = this.sql
			.exec<{ update_id: number; payload: string; attempts: number }>(
				"SELECT update_id, payload, attempts FROM inbox WHERE done_at IS NULL ORDER BY update_id LIMIT 1",
			)
			.toArray();
		const row = rows[0];
		return row ? { updateId: row.update_id, payload: row.payload, attempts: row.attempts } : null;
	}

	bumpAttempts(updateId: number): void {
		this.sql.exec("UPDATE inbox SET attempts = attempts + 1 WHERE update_id = ?", updateId);
	}

	/**
	 * Marks an update as dealt with. The row stays for a while, without its content, so that the
	 * same update is recognised if Telegram delivers it again.
	 */
	finishJob(updateId: number, now: number): void {
		this.sql.exec("UPDATE inbox SET done_at = ?, payload = '' WHERE update_id = ?", now, updateId);
	}

	/** The unfinished updates of one album (photos or files sent together), lowest update_id first. */
	albumJobs(mediaGroupId: string): Job[] {
		return this.sql
			.exec<{ update_id: number; payload: string; attempts: number }>(
				// Finished rows have an empty payload, which is not JSON: the CASE keeps json_extract
				// away from them whatever order SQLite checks the conditions in.
				`SELECT update_id, payload, attempts FROM inbox
				 WHERE done_at IS NULL
				 AND json_extract(CASE WHEN done_at IS NULL THEN payload END, '$.message.media_group_id') = ?
				 ORDER BY update_id`,
				mediaGroupId,
			)
			.toArray()
			.map((row) => ({ updateId: row.update_id, payload: row.payload, attempts: row.attempts }));
	}

	/** Forgets finished updates older than `cutoff`. */
	purgeFinishedJobs(cutoff: number): void {
		this.sql.exec("DELETE FROM inbox WHERE done_at IS NOT NULL AND done_at < ?", cutoff);
	}

	// ---- conversations ----

	getConversation(threadId: number): Conversation | null {
		const rows = this.sql
			.exec<ConversationRow>(
				"SELECT thread_id, title, title_set, model_id, updated_at FROM conversations WHERE thread_id = ?",
				threadId,
			)
			.toArray();
		const row = rows[0];
		if (!row) return null;
		return {
			threadId: row.thread_id,
			title: row.title,
			titleSet: row.title_set === 1,
			modelId: row.model_id,
			updatedAt: row.updated_at,
		};
	}

	/** Creates the conversation, or updates its model and "last touched" time. */
	saveConversation(threadId: number, modelId: string, now: number): void {
		this.sql.exec(
			`INSERT INTO conversations (thread_id, model_id, created_at, updated_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT (thread_id) DO UPDATE SET model_id = excluded.model_id, updated_at = excluded.updated_at`,
			threadId,
			modelId,
			now,
			now,
		);
	}

	/** Records that the bot has dealt with this topic's title; `title` is null when naming failed. */
	markTitle(threadId: number, title: string | null): void {
		this.sql.exec("UPDATE conversations SET title_set = 1, title = ? WHERE thread_id = ?", title, threadId);
	}

	// ---- messages ----

	/** Stores a message. Files are kept only as Telegram references, never their content. */
	addMessage(threadId: number, role: ChatMessage["role"], text: string, now: number, files: FileRef[] = []): void {
		this.sql.exec(
			"INSERT INTO messages (thread_id, role, text, attachments, created_at) VALUES (?, ?, ?, ?, ?)",
			threadId,
			role,
			text,
			files.length > 0 ? JSON.stringify(files) : null,
			now,
		);
	}

	/** The last `limit` messages of a thread, oldest first. */
	recentMessages(threadId: number, limit: number): StoredMessage[] {
		const rows = this.sql
			.exec<{ role: string; text: string; attachments: string | null }>(
				"SELECT role, text, attachments FROM messages WHERE thread_id = ? ORDER BY id DESC LIMIT ?",
				threadId,
				limit,
			)
			.toArray();
		return rows.reverse().map((row) => {
			const message: StoredMessage = { role: row.role === "assistant" ? "assistant" : "user", text: row.text };
			if (row.attachments) message.files = JSON.parse(row.attachments) as FileRef[];
			return message;
		});
	}

	deleteThread(threadId: number): void {
		this.sql.exec("DELETE FROM messages WHERE thread_id = ?", threadId);
		this.sql.exec("DELETE FROM conversations WHERE thread_id = ?", threadId);
	}

	/** Deletes every conversation, message and setting. The daily counter stays, so the limit cannot be reset. */
	deleteAll(): void {
		this.sql.exec("DELETE FROM messages");
		this.sql.exec("DELETE FROM conversations");
		this.sql.exec("DELETE FROM settings");
	}

	/** Deletes conversations (and their messages) not touched since `cutoff`. */
	purgeOlderThan(cutoff: number): void {
		this.sql.exec(
			"DELETE FROM messages WHERE thread_id IN (SELECT thread_id FROM conversations WHERE updated_at < ?)",
			cutoff,
		);
		this.sql.exec("DELETE FROM conversations WHERE updated_at < ?", cutoff);
	}

	// ---- settings ----

	getSetting(key: string): string | null {
		const rows = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", key).toArray();
		return rows[0]?.value ?? null;
	}

	setSetting(key: string, value: string): void {
		this.sql.exec(
			"INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
			key,
			value,
		);
	}

	deleteSetting(key: string): void {
		this.sql.exec("DELETE FROM settings WHERE key = ?", key);
	}

	// ---- usage ----

	/** Answered questions on `day` (a UTC date, "2026-12-10"). */
	usageOn(day: string): number {
		const rows = this.sql.exec<{ count: number }>("SELECT count FROM usage WHERE day = ?", day).toArray();
		return rows[0]?.count ?? 0;
	}

	bumpUsage(day: string): void {
		this.sql.exec(
			"INSERT INTO usage (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1",
			day,
		);
	}
}
