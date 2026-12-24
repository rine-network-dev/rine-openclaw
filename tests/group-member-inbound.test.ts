import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { probe } = vi.hoisted(() => ({ probe: vi.fn() }));

vi.mock("@rine-network/core", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@rine-network/core")>();
	return { ...actual, probeReadability: probe };
});

import { configDirAt } from "@rine-network/core";
import { makeOnMessage } from "../src/dispatch.js";
import { isPinnedGroupMember } from "../src/inbound.js";
import type { RineClient } from "../src/rine-client.js";
import type { GroupPostEntry, RineInbound } from "../src/types.js";
import { logger, rineConfig } from "./helpers.js";

const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const MEMBER = "22222222-2222-4222-8222-222222222222";

const entry = (over: Partial<GroupPostEntry> = {}): GroupPostEntry => ({
	groupId: GROUP_ID,
	handle: "#supply-chain@acme.rine.network",
	mode: "allowed",
	join: false,
	open: false,
	members: [MEMBER],
	...over,
});

const message = (over: Partial<RineInbound> = {}): RineInbound => ({
	id: "m1",
	conversationId: "c1",
	fromHandle: "carol@partner.rine.network",
	fromAgentId: MEMBER,
	type: "rine.v1.dm",
	isGroup: true,
	groupId: GROUP_ID,
	groupHandle: "#supply-chain@acme.rine.network",
	encryptedPayload: "x",
	encryptionVersion: "hpke-hybrid-v2",
	...over,
});

function harness(groupPosts: GroupPostEntry[] | undefined, live: () => GroupPostEntry[] | undefined = () => groupPosts) {
	const dispatch = vi.fn(async () => {});
	const markDelivered = vi.fn(async () => 1);
	const onMessage = makeOnMessage({
		client: {
			markDelivered,
			readLimits: () => ({ sendTo: undefined, answerSenders: false, groupPosts: live() }),
			dir: configDirAt(join(tmpdir(), "rine-group-member-absent")),
		} as unknown as RineClient,
		config: rineConfig({ allowFrom: ["@acme.rine.network"], groupPosts }),
		agentId: "agent-1",
		logger: logger(),
		dispatch,
		signal: new AbortController().signal,
	});
	return { onMessage, dispatch };
}

describe("isPinnedGroupMember", () => {
	it("holds for a pinned member's message in a group that is not off", () => {
		expect(isPinnedGroupMember(message(), [entry()])).toBe(true);
		expect(isPinnedGroupMember(message(), [entry({ mode: "ask" })])).toBe(true);
	});

	it("holds for no one else", () => {
		expect(isPinnedGroupMember(message(), [entry({ mode: "off" })])).toBe(false);
		expect(isPinnedGroupMember(message(), [entry({ members: [] })])).toBe(false);
		expect(isPinnedGroupMember(message(), [entry({ groupId: "other" })])).toBe(false);
		expect(isPinnedGroupMember(message({ fromAgentId: undefined }), [entry()])).toBe(false);
		expect(isPinnedGroupMember(message({ groupId: undefined }), [entry()])).toBe(false);
		expect(isPinnedGroupMember(message(), undefined)).toBe(false);
	});
});

describe("a pinned group member outside allowFrom", () => {
	beforeEach(() => {
		probe.mockReset();
		probe.mockResolvedValue({ kind: "opened" });
	});

	it("reaches the agent through the group", async () => {
		const { onMessage, dispatch } = harness([entry()]);
		await onMessage(message());
		expect(dispatch).toHaveBeenCalledOnce();
	});

	it("is still quarantined when the same sender writes directly", async () => {
		const { onMessage, dispatch } = harness([entry()]);
		await onMessage(message({ isGroup: false, groupId: undefined, groupHandle: undefined }));
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("is quarantined in a group that is off or not pinned for the sender, and with no groupPosts at all", async () => {
		for (const groups of [[entry({ mode: "off" })], [entry({ members: [] })], undefined]) {
			const { onMessage, dispatch } = harness(groups);
			await onMessage(message());
			expect(dispatch).not.toHaveBeenCalled();
		}
	});

	it("stops reaching the agent as soon as the live list turns the group off or drops the member", async () => {
		let live: GroupPostEntry[] | undefined = [entry()];
		const { onMessage, dispatch } = harness([entry()], () => live);
		await onMessage(message({ id: "m1" }));
		expect(dispatch).toHaveBeenCalledOnce();
		live = [entry({ mode: "off" })];
		await onMessage(message({ id: "m2" }));
		live = [entry({ members: [] })];
		await onMessage(message({ id: "m3" }));
		expect(dispatch).toHaveBeenCalledOnce();
	});

	it("is quarantined when the live config cannot be read", async () => {
		const { onMessage, dispatch } = harness([entry()], () => {
			throw new Error("config unreadable");
		});
		await onMessage(message());
		expect(dispatch).not.toHaveBeenCalled();
	});
});
