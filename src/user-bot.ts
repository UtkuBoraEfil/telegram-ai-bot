import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/** One per Telegram user. Filled in by a later task. */
export class UserBot extends DurableObject<Env> {}
