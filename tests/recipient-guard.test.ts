import { describe, expect, it, vi } from "vitest";
import type { GroupFacts, JoinFacts, Limits } from "../src/group-post-guard.js";
import {
	NOT_ALLOWED_SENTENCE,
	PUBLIC_DESK_SENTENCE,
	type Lookups,
	answerableSender,
	decideCall,
	decideReply,
	decideSend,
	failClosed,
} from "../src/recipient-guard.js";
import type { GroupPostEntry, RineInbound } from "../src/types.js";

const ALICE = "alice@acme.rine.network";
const BOB = "bob@lab.rine.network";
const STRANGER = "mallory@evil.rine.network";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const GROUP = "#supply-chain@acme.rine.network";

const entry = (over: Partial<GroupPostEntry> = {}): GroupPostEntry => ({
	groupId: GROUP_ID,
	handle: GROUP,
	mode: "allowed",
	join: false,
	open: false,
	members: [],
	...over,
});

const limits = (over: Partial<Limits> = {}): Limits => ({
	sendTo: [ALICE],
	answerSenders: false,
	groupPosts: undefined,
	...over,
});

const closedFacts: GroupFacts = {
	enrollmentPolicy: "closed",
	mls: true,
	hasState: true,
	treeWithin: true,
};

function lookups(over: Partial<Lookups> = {}): Lookups {
	return {
		messageSender: vi.fn(async () => undefined),
		groupFacts: vi.fn(async () => closedFacts),
		joinFacts: vi.fn(async () => ({ invited: true, enrollmentPolicy: "closed" })),
		...over,
	};
}

const call = (tool: string, params: Record<string, unknown> = {}) => ({ tool, params });
const decide = (
	l: Limits,
	tool: string,
	params: Record<string, unknown> = {},
	answers?: string,
	lk: Lookups = lookups(),
) => decideCall(l, call(tool, params), answers, lk);

describe("with no limit set", () => {
	const none = { sendTo: undefined, answerSenders: false, groupPosts: undefined };

	it("allows every tool, whoever it names, and asks nothing", async () => {
		const lk = lookups();
		for (const tool of ["rine_send", "rine_reply", "rine_discover", "rine_group_join", "rine_new_thing"]) {
			await expect(decide(none, tool, { to: STRANGER, group: "x" }, undefined, lk)).resolves.toEqual({
				allow: true,
			});
		}
		await expect(decide(none, "rine_send", { to: GROUP }, undefined, lk)).resolves.toEqual({ allow: true });
		expect(lk.groupFacts).not.toHaveBeenCalled();
	});

	it("allows a send to a group handle straight through decideSend, asking nothing", async () => {
		const lk = lookups();
		await expect(decideSend(none, GROUP, undefined, lk)).resolves.toEqual({ allow: true });
		expect(lk.groupFacts).not.toHaveBeenCalled();
	});
});

describe("with sendTo set", () => {
	it("allows a send to a listed full handle, in any case, and refuses everyone else", async () => {
		for (const tool of ["rine_send", "rine_send_and_wait"]) {
			await expect(decide(limits(), tool, { to: ALICE })).resolves.toEqual({ allow: true });
			await expect(decide(limits(), tool, { to: ALICE.toUpperCase() })).resolves.toEqual({ allow: true });
			await expect(decide(limits(), tool, { to: STRANGER })).resolves.toEqual({
				allow: false,
				reason: NOT_ALLOWED_SENTENCE,
			});
		}
	});

	it("refuses an agent id, a short handle, a bare org name, a padded handle and a non-string target", async () => {
		const targets = [
			"11111111-1111-4111-8111-111111111111",
			"alice@acme",
			"@acme.rine.network",
			"acme.rine.network",
			` ${ALICE}`,
			"*",
			["alice@acme.rine.network"],
			undefined,
		];
		for (const to of targets) {
			const verdict = await decide(limits({ sendTo: [ALICE, "alice@acme"] }), "rine_send", { to });
			expect(verdict.allow).toBe(false);
		}
	});

	it("refuses everyone when the list is empty", async () => {
		await expect(decide(limits({ sendTo: [] }), "rine_send", { to: ALICE })).resolves.toMatchObject({
			allow: false,
		});
	});

	it("refuses rine_reply even to a listed sender, because a model-chosen reply names no one the guard can read", async () => {
		await expect(decide(limits(), "rine_reply", { message_id: "m1", payload: {} })).resolves.toEqual({
			allow: false,
			reason: NOT_ALLOWED_SENTENCE,
		});
	});

	it("refuses the tools that find or invite strangers", async () => {
		for (const tool of ["rine_discover", "rine_discover_groups", "rine_group_create", "rine_group_invite"]) {
			const verdict = await decide(limits(), tool);
			expect(verdict.allow).toBe(false);
		}
	});

	it("allows the tools that name no recipient", async () => {
		const free = [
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
		];
		for (const tool of free) await expect(decide(limits(), tool)).resolves.toEqual({ allow: true });
	});

	it("refuses a rine tool the guard does not know, and leaves a tool of another plugin alone", async () => {
		await expect(decide(limits(), "rine_added_later")).resolves.toMatchObject({ allow: false });
		await expect(decide(limits(), "web_search")).resolves.toEqual({ allow: true });
	});

	it("judges rine_pay by the sender of the quote and never lets the answer rule pay a stranger", async () => {
		const sender = vi.fn(async () => STRANGER);
		const lk = lookups({ messageSender: sender });
		const l = limits({ answerSenders: true });
		await expect(decide(l, "rine_pay", { message_id: "q1" }, STRANGER, lk)).resolves.toMatchObject({
			allow: false,
		});
		expect(sender).toHaveBeenCalledWith("q1");
		sender.mockResolvedValue(ALICE);
		await expect(decide(l, "rine_pay", { message_id: "q1" }, undefined, lk)).resolves.toEqual({
			allow: true,
		});
	});

	it("judges rine_fulfill by the sender of the payment, which the answer rule may cover", async () => {
		const lk = lookups({ messageSender: vi.fn(async () => BOB) });
		await expect(decide(limits(), "rine_fulfill", { message_id: "p1" }, BOB, lk)).resolves.toMatchObject({
			allow: false,
		});
		await expect(
			decide(limits({ answerSenders: true }), "rine_fulfill", { message_id: "p1" }, BOB, lk),
		).resolves.toEqual({ allow: true });
	});

	it("refuses pay and fulfill when the message names no sender or no id", async () => {
		const lk = lookups({ messageSender: vi.fn(async () => undefined) });
		await expect(decide(limits(), "rine_pay", { message_id: "q1" }, undefined, lk)).resolves.toMatchObject({
			allow: false,
		});
		await expect(decide(limits(), "rine_pay", {}, undefined, lk)).resolves.toMatchObject({ allow: false });
	});

	it("lets a thrown lookup reach the caller, which stops the call", async () => {
		const lk = lookups({
			messageSender: vi.fn(async () => {
				throw new Error("network down");
			}),
		});
		await expect(decide(limits(), "rine_pay", { message_id: "q1" }, undefined, lk)).rejects.toThrow(
			"network down",
		);
		const verdict = await failClosed(() => decide(limits(), "rine_pay", { message_id: "q1" }, undefined, lk));
		expect(verdict.allow).toBe(false);
	});
});

describe("with answerSenders set", () => {
	const l = limits({ answerSenders: true });

	it("allows a send to the handle being answered and no other outside the list", async () => {
		await expect(decide(l, "rine_send", { to: STRANGER }, STRANGER)).resolves.toEqual({ allow: true });
		await expect(decide(l, "rine_send", { to: BOB }, STRANGER)).resolves.toEqual({
			allow: false,
			reason: PUBLIC_DESK_SENTENCE,
		});
	});

	it("refuses the stranger when the call carries no answerable turn", async () => {
		await expect(decide(l, "rine_send", { to: STRANGER }, undefined)).resolves.toMatchObject({ allow: false });
	});

	it("still refuses rine_reply, a group and an agent id", async () => {
		await expect(decide(l, "rine_reply", { message_id: "m" }, STRANGER)).resolves.toMatchObject({ allow: false });
		await expect(decide(l, "rine_send", { to: GROUP }, STRANGER)).resolves.toMatchObject({ allow: false });
		await expect(decide(l, "rine_send", { to: "11111111-1111-4111-8111-111111111111" }, STRANGER)).resolves.toMatchObject({
			allow: false,
		});
	});
});

describe("answerableSender and decideReply", () => {
	const msg = (over: Partial<RineInbound> = {}): RineInbound => ({
		id: "m1",
		conversationId: "c1",
		fromHandle: STRANGER,
		fromAgentId: "22222222-2222-4222-8222-222222222222",
		type: "rine.v1.dm",
		isGroup: false,
		encryptedPayload: "x",
		encryptionVersion: "hpke-hybrid-v2",
		...over,
	});

	it("names the sender of a direct message the server authenticated", () => {
		expect(answerableSender(msg({ fromHandle: "Mallory@Evil.rine.network" }))).toBe(STRANGER);
	});

	it("names nobody for a group message, an unauthenticated sender or a sender that is no full handle", () => {
		expect(answerableSender(msg({ isGroup: true }))).toBeUndefined();
		expect(answerableSender(msg({ fromAgentId: undefined }))).toBeUndefined();
		expect(answerableSender(msg({ fromHandle: "22222222-2222-4222-8222-222222222222" }))).toBeUndefined();
	});

	it("replies to a listed sender, and to a stranger only when answerSenders covers an authenticated one", () => {
		expect(decideReply(limits(), msg({ fromHandle: ALICE }))).toEqual({ allow: true });
		expect(decideReply(limits(), msg())).toMatchObject({ allow: false });
		expect(decideReply(limits({ answerSenders: true }), msg())).toEqual({ allow: true });
		expect(decideReply(limits({ answerSenders: true }), msg({ fromAgentId: undefined }))).toMatchObject({
			allow: false,
		});
		expect(decideReply(limits({ sendTo: undefined }), msg())).toEqual({ allow: true });
	});

	it("refuses a reply into a group", () => {
		expect(decideReply(limits(), msg({ isGroup: true, fromHandle: ALICE }))).toMatchObject({ allow: false });
	});
});

describe("group posts", () => {
	const send = (l: Limits, lk: Lookups = lookups()) => decide(l, "rine_send", { to: GROUP }, undefined, lk);

	it("refuses every group when sendTo is set and no list is", async () => {
		const lk = lookups();
		await expect(send(limits(), lk)).resolves.toMatchObject({ allow: false });
		expect(lk.groupFacts).not.toHaveBeenCalled();
	});

	it("refuses an unlisted group, a group listed off or ask, and says so in the fixed sentence", async () => {
		const unlisted = limits({ groupPosts: [entry({ handle: "#other@acme.rine.network" })] });
		await expect(send(unlisted)).resolves.toEqual({
			allow: false,
			reason: expect.stringContaining(`You can't post in ${GROUP} while you use apps. Nothing was sent.`),
		});
		for (const mode of ["off", "ask"] as const) {
			await expect(send(limits({ groupPosts: [entry({ mode })] }))).resolves.toMatchObject({ allow: false });
		}
	});

	it("allows a listed group whose tree holds only the listed members", async () => {
		await expect(send(limits({ groupPosts: [entry()] }))).resolves.toEqual({ allow: true });
	});

	it("allows a group post with only groupPosts set, and leaves direct sends unlimited", async () => {
		const l = limits({ sendTo: undefined, groupPosts: [entry()] });
		await expect(send(l)).resolves.toEqual({ allow: true });
		await expect(decide(l, "rine_send", { to: STRANGER })).resolves.toEqual({ allow: true });
		await expect(send(limits({ sendTo: undefined, groupPosts: [] }))).resolves.toMatchObject({ allow: false });
	});

	it("refuses with the roster-changed sentence when the tree holds someone else", async () => {
		const lk = lookups({ groupFacts: vi.fn(async () => ({ ...closedFacts, treeWithin: false })) });
		await expect(send(limits({ groupPosts: [entry()] }), lk)).resolves.toEqual({
			allow: false,
			reason: expect.stringContaining(`${GROUP} has a new member since your posts there were allowed`),
		});
	});

	it("refuses an open-enrolment group, a Sender Key group and a group with no local state", async () => {
		const l = limits({ groupPosts: [entry()] });
		for (const facts of [
			{ ...closedFacts, enrollmentPolicy: "open" },
			{ ...closedFacts, mls: false },
			{ ...closedFacts, hasState: false },
		]) {
			const lk = lookups({ groupFacts: vi.fn(async () => facts) });
			await expect(send(l, lk)).resolves.toMatchObject({ allow: false });
		}
	});

	it("lets a failing group read reach the caller, which stops the post", async () => {
		const lk = lookups({
			groupFacts: vi.fn(async () => {
				throw new Error("sync failed");
			}),
		});
		const l = limits({ groupPosts: [entry()] });
		await expect(send(l, lk)).rejects.toThrow("sync failed");
		await expect(failClosed(() => send(l, lk))).resolves.toMatchObject({ allow: false });
	});

	it("posts to an open entry only with answerSenders, and then reads no tree", async () => {
		const lk = lookups();
		const open = entry({ open: true });
		await expect(send(limits({ groupPosts: [open] }), lk)).resolves.toMatchObject({ allow: false });
		await expect(send(limits({ groupPosts: [open], answerSenders: true }), lk)).resolves.toEqual({
			allow: true,
		});
		expect(lk.groupFacts).not.toHaveBeenCalled();
	});

	it("refuses a group named by its id", async () => {
		const l = limits({ groupPosts: [entry()] });
		await expect(decide(l, "rine_send", { to: GROUP_ID })).resolves.toMatchObject({ allow: false });
	});
});

describe("rine_group_join", () => {
	const join = (l: Limits, group: unknown, facts: JoinFacts = { invited: true, enrollmentPolicy: "closed" }) =>
		decide(l, "rine_group_join", { group }, undefined, lookups({ joinFacts: vi.fn(async () => facts) }));
	const listed = limits({ groupPosts: [entry({ join: true })] });

	it("allows the listed group, by its id or handle, when an invitation waits and it is not open", async () => {
		await expect(join(listed, GROUP_ID)).resolves.toEqual({ allow: true });
		await expect(join(listed, GROUP.toUpperCase())).resolves.toEqual({ allow: true });
	});

	it("refuses a bare name, an unlisted group, a group without join, and a missing parameter", async () => {
		await expect(join(listed, "supply-chain")).resolves.toMatchObject({ allow: false });
		await expect(join(listed, "44444444-4444-4444-8444-444444444444")).resolves.toMatchObject({ allow: false });
		await expect(join(limits({ groupPosts: [entry()] }), GROUP)).resolves.toMatchObject({ allow: false });
		await expect(join(listed, undefined)).resolves.toMatchObject({ allow: false });
		await expect(join(limits(), GROUP)).resolves.toMatchObject({ allow: false });
	});

	it("refuses without an invitation, with an open or unreadable group, unless the entry says open", async () => {
		await expect(join(listed, GROUP, { invited: false, enrollmentPolicy: "closed" })).resolves.toMatchObject({
			allow: false,
		});
		await expect(join(listed, GROUP, { invited: true, enrollmentPolicy: "open" })).resolves.toMatchObject({
			allow: false,
		});
		await expect(join(listed, GROUP, { invited: true, enrollmentPolicy: undefined })).resolves.toMatchObject({
			allow: false,
		});
		const open = limits({ groupPosts: [entry({ join: true, open: true })] });
		await expect(join(open, GROUP, { invited: true, enrollmentPolicy: "open" })).resolves.toEqual({
			allow: true,
		});
	});

	it("applies with only groupPosts set", async () => {
		await expect(join(limits({ sendTo: undefined, groupPosts: [entry()] }), GROUP)).resolves.toMatchObject({
			allow: false,
		});
	});
});
