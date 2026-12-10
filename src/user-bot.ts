import { DurableObject } from "cloudflare:workers";
import type { BotContext } from "./chat";
import { handleUpdate } from "./commands";
import { intSetting, type Env } from "./env";
import { langFor, t } from "./i18n";
import { UserStore } from "./store";
import { sendText, targetOf, type TgUpdate } from "./telegram";

const MAX_ATTEMPTS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One per Telegram user: their inbox, conversations, messages and settings. */
export class UserBot extends DurableObject<Env> {
	private readonly store: UserStore;
	/** True while alarm() is working, so a second call cannot handle the same update alongside it. */
	private working = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new UserStore(ctx.storage.sql);
	}

	/** Called by the gate. Stores the update and returns at once; the alarm does the work. */
	async enqueue(update: TgUpdate): Promise<void> {
		this.store.enqueue(update.update_id, JSON.stringify(update), Date.now());
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
	}

	/** Works through the inbox in update_id order, one update at a time. */
	override async alarm(alarmInfo?: AlarmInvocationInfo): Promise<void> {
		if (alarmInfo?.retryCount) console.log(JSON.stringify({ event: "alarm_retry", retry_count: alarmInfo.retryCount }));
		if (this.working) return;
		this.working = true;
		try {
			await this.drainInbox();
		} finally {
			this.working = false;
		}
	}

	private async drainInbox(): Promise<void> {
		const bot: BotContext = {
			env: this.env,
			store: this.store,
			sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
			now: () => Date.now(),
		};

		for (;;) {
			const job = this.store.nextJob();
			if (!job) break;
			const update = JSON.parse(job.payload) as TgUpdate;

			if (job.attempts >= MAX_ATTEMPTS) {
				// Failed twice (or the object restarted twice mid-job): give up, so nothing loops or bills forever.
				this.store.finishJob(job.updateId, Date.now());
				await this.reportFailure(update);
				continue;
			}

			// Counted before the work starts, so a crash in the middle still uses up an attempt.
			this.store.bumpAttempts(job.updateId);
			console.log(JSON.stringify({ event: "job_start", update_id: job.updateId, attempt: job.attempts + 1 }));
			try {
				await handleUpdate(bot, update);
				this.store.finishJob(job.updateId, Date.now());
			} catch (error) {
				console.error(
					JSON.stringify({
						event: "update_failed",
						update_id: job.updateId,
						error: error instanceof Error ? error.name : "unknown",
					}),
				);
			}
		}

		// Telegram re-delivers an update for at most 24 hours; after that its id need not be remembered.
		this.store.purgeFinishedJobs(Date.now() - DAY_MS);
		const retentionDays = intSetting(this.env.RETENTION_DAYS, 0);
		if (retentionDays > 0) this.store.purgeOlderThan(Date.now() - retentionDays * DAY_MS);
	}

	private async reportFailure(update: TgUpdate): Promise<void> {
		const message = update.message ?? update.callback_query?.message;
		const from = update.message?.from ?? update.callback_query?.from;
		if (!message) return;
		try {
			await sendText(this.env.TELEGRAM_BOT_TOKEN, targetOf(message), t(langFor(from?.language_code), "job_failed"));
		} catch {
			// Telegram is unreachable; there is nobody to tell.
		}
	}
}
