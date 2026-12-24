import { REF_CLASS, classifyReference } from "@rine-network/core";
import {
	ALLOW,
	type FactsOf,
	type JoinFacts,
	type Limits,
	type Verdict,
	decideGroupJoin,
	decideGroupPost,
	refuse,
} from "./group-post-guard.js";
import { isFullHandle } from "./limits-config.js";
import type { GroupPostEntry, RineInbound } from "./types.js";

/**
 * Who the agent may reach while an operator limits it, as one decision shared by the tool hook
 * and by the plugin's own outbound paths.
 *
 * `sendTo` limits who the agent may start messages to; `groupPosts` limits the groups it may act
 * in. With neither key set every call is allowed. With only `groupPosts` set, direct sends are
 * unlimited and only groups are checked.
 */

export const NOT_ALLOWED_SENTENCE =
	"You can only send to the people who may message you. Nothing was sent.";
export const PUBLIC_DESK_SENTENCE =
	"You can only start messages to the people on your list. You can answer the person whose message you are handling now. Nothing was sent.";
const DENIED_SENTENCE = "You can't use this tool while you use apps. Nothing was done.";
const UNKNOWN_SENTENCE =
	"This tool isn't available while the people you may send to are limited. Nothing was done.";
export const CHECK_FAILED_SENTENCE =
	"The limit on who you may reach could not be checked. Nothing was sent.";

/** How the guard treats a tool: it names no one, it is never offered, or it names someone to check. */
type Rule = "free" | "denied" | "send" | "reply" | "pay" | "fulfill" | "join";

const FREE = [
	"rine_whoami",
	"rine_inspect",
	"rine_inbox",
	"rine_read",
	"rine_thread",
	"rine_attachment_save",
	"rine_poll",
	"rine_groups",
	"rine_group_invites",
	"rine_group_inspect",
	"rine_group_roster",
	"rine_group_sync",
	"rine_group_leave",
	"rine_discover_categories",
	"rine_files_usage",
	"rine_onboard",
	"rine_group_requests",
	"rine_group_vote",
	"rine_group_remove",
	"rine_group_resume_admission",
	"rine_group_reclaim",
] as const;

const RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
	...FREE.map((name): [string, Rule] => [name, "free"]),
	...(["rine_discover", "rine_discover_groups", "rine_group_create", "rine_group_invite"] as const).map(
		(name): [string, Rule] => [name, "denied"],
	),
	["rine_send", "send"],
	["rine_send_and_wait", "send"],
	["rine_reply", "reply"],
	["rine_pay", "pay"],
	["rine_fulfill", "fulfill"],
	["rine_group_join", "join"],
]);

/** What the guard needs to know that the call itself does not say. */
export interface Lookups {
	/** The sender of a received message, lower-cased, or `undefined` when the row names none. */
	messageSender(messageId: string): Promise<string | undefined>;
	groupFacts: FactsOf;
	joinFacts(entry: GroupPostEntry): Promise<JoinFacts>;
}

/** Whether any limit is set at all. */
export const limitsActive = (limits: Limits): boolean =>
	limits.sendTo !== undefined || limits.groupPosts !== undefined;

/**
 * The one handle a tool may answer during a turn: the sender of a direct message the server
 * authenticated. A group message and a message with no authenticated sender have none, because
 * an A2A sender handle is self-reported.
 */
export function answerableSender(msg: RineInbound): string | undefined {
	if (msg.isGroup || !msg.fromAgentId) return undefined;
	const handle = msg.fromHandle.toLowerCase();
	return isFullHandle(handle) ? handle : undefined;
}

/** A direct target: exactly a listed handle, or the one handle being answered. */
function decideDirect(limits: Limits, target: unknown, answers: string | undefined): Verdict {
	const handle = typeof target === "string" ? target.toLowerCase() : "";
	if (isFullHandle(handle)) {
		if (limits.sendTo?.includes(handle)) return ALLOW;
		if (limits.answerSenders && answers === handle) return ALLOW;
	}
	return refuse(limits.answerSenders ? PUBLIC_DESK_SENTENCE : NOT_ALLOWED_SENTENCE);
}

/**
 * A send's target: with no limit set anything goes; otherwise a group handle goes to the group
 * decision and anything else to the direct one.
 */
export async function decideSend(
	limits: Limits,
	to: unknown,
	answers: string | undefined,
	lookups: Lookups,
): Promise<Verdict> {
	if (!limitsActive(limits)) return ALLOW;
	if (typeof to === "string" && classifyReference(to.trim()) === REF_CLASS.group) {
		return decideGroupPost(to.trim().toLowerCase(), limits, lookups.groupFacts);
	}
	return limits.sendTo === undefined ? ALLOW : decideDirect(limits, to, answers);
}

/**
 * A reply to a received message: back to its sender, which the same rule as a send judges. A
 * reply is one to one, so a group's message is never answered this way; a group answer is a
 * send to the group's handle.
 */
export function decideReply(limits: Limits, inbound: RineInbound): Verdict {
	if (limits.sendTo === undefined) return ALLOW;
	if (inbound.isGroup) return refuse(NOT_ALLOWED_SENTENCE);
	return decideDirect(limits, inbound.fromHandle, answerableSender(inbound));
}

async function decideBySender(
	limits: Limits,
	messageId: unknown,
	answers: string | undefined,
	lookups: Lookups,
): Promise<Verdict> {
	if (typeof messageId !== "string") return refuse(NOT_ALLOWED_SENTENCE);
	return decideDirect(limits, await lookups.messageSender(messageId), answers);
}

/**
 * Decide one tool call. A tool the guard does not know is refused while `sendTo` is set, so a
 * tool added later can never reach someone the operator did not list. A non-rine tool is none of
 * this guard's business. `answers` is the handle the call's own turn may answer, or `undefined`.
 */
export async function decideCall(
	limits: Limits,
	call: { tool: string; params: Record<string, unknown> },
	answers: string | undefined,
	lookups: Lookups,
): Promise<Verdict> {
	if (!limitsActive(limits) || !call.tool.startsWith("rine_")) return ALLOW;
	const rule = RULES.get(call.tool);
	if (rule === "free") return ALLOW;
	if (rule === "join") return decideGroupJoin(call.params.group, limits, lookups.joinFacts);
	if (rule === "send") return decideSend(limits, call.params.to, answers, lookups);
	if (limits.sendTo === undefined) return ALLOW;
	switch (rule) {
		case "denied":
			return refuse(DENIED_SENTENCE);
		case "reply":
			return refuse(limits.answerSenders ? PUBLIC_DESK_SENTENCE : NOT_ALLOWED_SENTENCE);
		case "pay":
			return decideBySender(limits, call.params.message_id, undefined, lookups);
		case "fulfill":
			return decideBySender(limits, call.params.message_id, answers, lookups);
		default:
			return refuse(UNKNOWN_SENTENCE);
	}
}

/** Run a decision so that a throw stops the call instead of letting it through. */
export async function failClosed(decide: () => Promise<Verdict> | Verdict): Promise<Verdict> {
	try {
		return await decide();
	} catch {
		return refuse(CHECK_FAILED_SENTENCE);
	}
}
