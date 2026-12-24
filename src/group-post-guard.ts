import type { GroupPostEntry, RineConfig } from "./types.js";

/** What the guard says about one call: let it through, or stop it with a sentence the model reads. */
export type Verdict = { allow: true } | { allow: false; reason: string };

export const ALLOW: Verdict = { allow: true };
export const refuse = (reason: string): Verdict => ({ allow: false, reason });

/** The limit keys of the resolved config, which are everything these guards read. */
export type Limits = Pick<RineConfig, "sendTo" | "answerSenders" | "groupPosts">;

/** The plugin does not know the org's name, so the sentences name it in general. */
const ORG = "your organisation";

export const offSentence = (handle: string): string =>
	`You can't post in ${handle} while you use apps. Nothing was sent. A person at ${ORG} can change this in rine.`;

export const OPEN_GROUP_SENTENCE =
	"You can't post in open groups while you use apps. Nothing was sent.";

export const changedSentence = (handle: string): string =>
	`${handle} has a new member since your posts there were allowed, so you can't post there until a person at ${ORG} allows it again. Nothing was sent.`;

export const JOIN_SENTENCE =
	`You can't join groups while you use apps unless a person at ${ORG} lets you. Nothing was done.`;

/** What the server and the local MLS state say about one group the agent may post in. */
export interface GroupFacts {
	enrollmentPolicy: string;
	/** The group takes MLS messages only, so a post is sealed to its tree. */
	mls: boolean;
	/** This agent holds the group's MLS state. */
	hasState: boolean;
	/** Every leaf of the tree other than this agent's own is one of the entry's members. */
	treeWithin: boolean;
}

export type FactsOf = (entry: GroupPostEntry) => Promise<GroupFacts>;

/** The entry for a handle, when the operator listed one. */
export const entryByHandle = (limits: Limits, handle: string): GroupPostEntry | undefined =>
	limits.groupPosts?.find((e) => e.handle === handle.toLowerCase());

/**
 * May the agent post in this group? An early refusal only: the seal re-checks the tree it
 * opens, which is the control. Listed with mode `allowed`, or refused. An `open` entry posts by
 * Sender Keys with no tree check and needs `answerSenders`. Any other entry needs a closed
 * group whose tree holds nobody outside `members`, read from local MLS state and never from the
 * server's roster.
 */
export async function decideGroupPost(
	handle: string,
	limits: Limits,
	factsOf: FactsOf,
): Promise<Verdict> {
	const entry = entryByHandle(limits, handle);
	if (!entry || entry.mode !== "allowed") return refuse(offSentence(handle));
	if (entry.open) return limits.answerSenders ? ALLOW : refuse(OPEN_GROUP_SENTENCE);
	const facts = await factsOf(entry);
	if (facts.enrollmentPolicy === "open") return refuse(OPEN_GROUP_SENTENCE);
	if (!facts.mls || !facts.hasState) return refuse(offSentence(handle));
	return facts.treeWithin ? ALLOW : refuse(changedSentence(handle));
}

/** What the server and the invitations say about a group the agent wants to join. */
export interface JoinFacts {
	/** An invitation to this group is waiting for the agent. */
	invited: boolean;
	/** `undefined` when the group row could not be read. */
	enrollmentPolicy: string | undefined;
}

/**
 * May the agent join the group named by `ref`? Only a listed group with `join` set, named by
 * exactly its id or its handle, with an invitation waiting, and not open unless the entry says
 * the group is open. A group row that cannot be read counts as open.
 */
export async function decideGroupJoin(
	ref: unknown,
	limits: Limits,
	joinFactsOf: (entry: GroupPostEntry) => Promise<JoinFacts>,
): Promise<Verdict> {
	if (typeof ref !== "string") return refuse(JOIN_SENTENCE);
	const wanted = ref.toLowerCase();
	const entry = limits.groupPosts?.find((e) => e.join && (e.groupId === wanted || e.handle === wanted));
	if (!entry) return refuse(JOIN_SENTENCE);
	const facts = await joinFactsOf(entry);
	if (!facts.invited) return refuse(JOIN_SENTENCE);
	if (entry.open) return ALLOW;
	return facts.enrollmentPolicy !== undefined && facts.enrollmentPolicy !== "open"
		? ALLOW
		: refuse(JOIN_SENTENCE);
}
