import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/** Single instance: owner and allow-list. Filled in by a later task. */
export class Registry extends DurableObject<Env> {}
