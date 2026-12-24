import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Limits } from "../src/group-post-guard.js";
import type { RineClient } from "../src/rine-client.js";
import type { RineInbound } from "../src/types.js";

// The plugin's own outbound paths (the channel's send, the auto-answer) never pass the tool
// hook, so each is judged where it calls the lifted tool handler. The handlers are the mocked
// boundary; the assertion in every refusal is that the handler never ran.
const { sendHandler, replyHandler, groupFacts } = vi.hoisted(() => ({
	sendHandler: vi.fn(async () => ({ id: "srv-1" }) as unknown),
	replyHandler: vi.fn(async () => ({ id: "srv-2" }) as unknown),
	groupFacts: vi.fn(),
}));

vi.mock("@rine-network/mcp/tools", () => ({
	tools: [
		{ name: "rine_reply", description: "", inputSchema: {}, handler: replyHandler },
		{ name: "rine_send", description: "", inputSchema: {}, handler: sendHandler },
	],
}));

vi.mock("../src/recipient-lookups.js", () => ({
	lookupsFor: () => ({ messageSender: vi.fn(), groupFacts, joinFacts: vi.fn() }),
}));

const { sendRineReply, sendRineText } = await import("../src/outbound.js");

const ALICE = "alice@acme.rine.network";
const STRANGER = "mallory@evil.rine.network";
const GROUP = "#supply-chain@acme.rine.network";

let current: () => Limits;
const client = {
	toolContext: { tag: "ctx" },
	readLimits: () => current(),
} as unknown as RineClient;

const inbound = (over: Partial<RineInbound> = {}): RineInbound => ({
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

beforeEach(() => {
	sendHandler.mockClear();
	replyHandler.mockClear();
	groupFacts.mockReset();
	current = () => ({ sendTo: [ALICE], answerSenders: false, groupPosts: undefined });
});

describe("sendRineText under a limit", () => {
	it("sends to a listed handle", async () => {
		await expect(sendRineText(client, ALICE, "hi")).resolves.toEqual({ messageId: "srv-1" });
		expect(sendHandler).toHaveBeenCalledOnce();
	});

	it("refuses anybody else with the fixed sentence and sends nothing", async () => {
		await expect(sendRineText(client, STRANGER, "hi")).rejects.toThrow(
			"You can only send to the people who may message you. Nothing was sent.",
		);
		expect(sendHandler).not.toHaveBeenCalled();
	});

	it("never takes the answer exception, because it has no turn to tie to", async () => {
		current = () => ({ sendTo: [], answerSenders: true, groupPosts: undefined });
		await expect(sendRineText(client, STRANGER, "hi")).rejects.toThrow(/Nothing was sent/);
		expect(sendHandler).not.toHaveBeenCalled();
	});

	it("refuses a group when sendTo is set and no list is, without reading the group", async () => {
		await expect(sendRineText(client, GROUP, "hi")).rejects.toThrow(/while you use apps/);
		expect(sendHandler).not.toHaveBeenCalled();
		expect(groupFacts).not.toHaveBeenCalled();
	});

	it("refuses a post when the group read fails, and sends nothing", async () => {
		current = () => ({
			sendTo: [ALICE],
			answerSenders: false,
			groupPosts: [
				{ groupId: "g1", handle: GROUP, mode: "allowed", join: false, open: false, members: [] },
			],
		});
		groupFacts.mockRejectedValue(new Error("sync failed"));
		await expect(sendRineText(client, GROUP, "hi")).rejects.toThrow(/could not be checked/);
		expect(sendHandler).not.toHaveBeenCalled();
	});

	it("reads the limit at each call, so a list added later is honoured", async () => {
		current = () => ({ sendTo: undefined, answerSenders: false, groupPosts: undefined });
		await sendRineText(client, STRANGER, "hi");
		current = () => ({ sendTo: [], answerSenders: false, groupPosts: undefined });
		await expect(sendRineText(client, STRANGER, "hi")).rejects.toThrow();
		expect(sendHandler).toHaveBeenCalledOnce();
	});

	it("refuses when the limit cannot be read", async () => {
		current = () => {
			throw new Error("config unreadable");
		};
		await expect(sendRineText(client, ALICE, "hi")).rejects.toThrow(/could not be checked/);
		expect(sendHandler).not.toHaveBeenCalled();
	});
});

describe("sendRineText with no limit set", () => {
	const none = () => ({ sendTo: undefined, answerSenders: false, groupPosts: undefined });

	it("posts to a group exactly as before, without reading the group", async () => {
		current = none;
		await expect(sendRineText(client, GROUP, "hi")).resolves.toEqual({ messageId: "srv-1" });
		expect(sendHandler).toHaveBeenCalledOnce();
		expect(groupFacts).not.toHaveBeenCalled();
	});

	it("sends to anybody directly", async () => {
		current = none;
		await expect(sendRineText(client, STRANGER, "hi")).resolves.toEqual({ messageId: "srv-1" });
	});
});

describe("sendRineReply under a limit", () => {
	it("replies to a sender on the list", async () => {
		await sendRineReply(client, inbound({ fromHandle: ALICE }), "ok", "rine.v1.dm");
		expect(replyHandler).toHaveBeenCalledOnce();
	});

	it("refuses a reply to an outside sender and sends nothing", async () => {
		await expect(sendRineReply(client, inbound(), "ok", "rine.v1.dm")).rejects.toThrow(/Nothing was sent/);
		expect(replyHandler).not.toHaveBeenCalled();
	});

	it("answers an authenticated direct sender when answerSenders is set, and no one else", async () => {
		current = () => ({ sendTo: [], answerSenders: true, groupPosts: undefined });
		await sendRineReply(client, inbound(), "ok", "rine.v1.dm");
		expect(replyHandler).toHaveBeenCalledOnce();
		await expect(
			sendRineReply(client, inbound({ fromAgentId: undefined }), "ok", "rine.v1.dm"),
		).rejects.toThrow(/Nothing was sent/);
		expect(replyHandler).toHaveBeenCalledOnce();
	});

	it("refuses a reply into a group", async () => {
		await expect(
			sendRineReply(client, inbound({ fromHandle: ALICE, isGroup: true, groupHandle: GROUP }), "ok", "rine.v1.dm"),
		).rejects.toThrow();
		expect(replyHandler).not.toHaveBeenCalled();
	});

	it("changes nothing when no limit is set", async () => {
		current = () => ({ sendTo: undefined, answerSenders: false, groupPosts: undefined });
		await sendRineReply(client, inbound(), "ok", "rine.v1.dm");
		expect(replyHandler).toHaveBeenCalledOnce();
	});
});
