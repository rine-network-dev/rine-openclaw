import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRineIdentity, resolveRineConfig } from "../src/config.js";
import type { Limits } from "../src/group-post-guard.js";
import { groupScopeFrom } from "../src/live-config.js";
import type { GroupPostEntry } from "../src/types.js";
import { type TestDirs, freshDirs } from "./identity.js";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const FRIEND = "22222222-2222-4222-8222-222222222222";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const GROUP_HANDLE = "#dev@acme.rine.network";

const mockSealAndPost = vi.fn();
const mockSender = vi.fn();
const mockSenderEncrypt = vi.fn();
const mockSync = vi.fn();
const mockOpen = vi.fn();

vi.mock("@rine-network/core", async (importOriginal) => {
	const orig = await importOriginal<typeof import("@rine-network/core")>();
	return {
		...orig,
		resolveActor: vi.fn(async () => ({ agentId: AGENT_ID })),
		normalizeHandle: (h: string) => h,
		getOrCreateSenderKey: (...a: unknown[]) => mockSender(...a),
		encryptGroupMessage: (...a: unknown[]) => mockSenderEncrypt(...a),
		sealAndPostMlsGroupMessage: (...a: unknown[]) => mockSealAndPost(...a),
		assertNoMlsDowngrade: () => {},
		syncMlsGroup: (...a: unknown[]) => mockSync(...a),
		openMlsGroup: (...a: unknown[]) => mockOpen(...a),
	};
});

const { buildRineClient } = await import("../src/rine-client.js");
const { sendRineText } = await import("../src/outbound.js");
const { tools } = await import("@rine-network/mcp/tools");
const rineSend = tools.find((t) => t.name === "rine_send");

const entry = (over: Partial<GroupPostEntry> = {}): GroupPostEntry => ({
	groupId: GROUP_ID,
	handle: GROUP_HANDLE,
	mode: "allowed",
	join: false,
	open: false,
	members: [FRIEND],
	...over,
});
const limits = (over: Partial<Limits> = {}): Limits => ({
	sendTo: [],
	answerSenders: false,
	groupPosts: [entry()],
	...over,
});

describe("groupScopeFrom", () => {
	const scope = (l: Limits) => groupScopeFrom(() => l)(GROUP_ID);

	it("leaves a group alone when neither limit is set", () => {
		expect(scope(limits({ sendTo: undefined, groupPosts: undefined }))).toBe("any");
	});

	it("refuses every group when sendTo is set and no list is", () => {
		expect(scope(limits({ groupPosts: undefined }))).toBe("refuse");
	});

	it("refuses an unlisted group and a group listed off or ask", () => {
		expect(scope(limits({ groupPosts: [entry({ groupId: "other" })] }))).toBe("refuse");
		expect(scope(limits({ groupPosts: [entry({ mode: "off" })] }))).toBe("refuse");
		expect(scope(limits({ groupPosts: [entry({ mode: "ask" })] }))).toBe("refuse");
	});

	it("scopes a closed group to its members", () => {
		expect(scope(limits())).toEqual({ members: [FRIEND] });
		expect(groupScopeFrom(() => limits())(GROUP_ID.toUpperCase())).toEqual({ members: [FRIEND] });
	});

	it("releases an open entry to Sender Keys only with answerSenders", () => {
		expect(scope(limits({ groupPosts: [entry({ open: true })] }))).toBe("refuse");
		expect(scope(limits({ groupPosts: [entry({ open: true })], answerSenders: true }))).toBe("senderKey");
	});

	it("refuses when the limits cannot be read", () => {
		expect(
			groupScopeFrom(() => {
				throw new Error("config unreadable");
			})(GROUP_ID),
		).toBe("refuse");
	});
});

describe("the client the plugin builds", () => {
	let dirs: TestDirs;
	let current: () => Limits;
	let mlsGroupId: string | null;
	const row = () => ({
		id: GROUP_ID,
		handle: GROUP_HANDLE,
		enrollment_policy: "closed",
		mls_group_id: mlsGroupId,
		mls_pending: false,
	});
	const http = {
		get: vi.fn(async (path: string) => (path === `/groups/${GROUP_ID}` ? row() : { items: [row()] })),
		post: vi.fn(async () => ({ id: "msg-1" })),
	};

	function build() {
		const built = buildRineClient(
			readRineIdentity(resolveRineConfig({ configDir: dirs.configDir, baseUrl: "https://rine.test" })),
			undefined,
			() => current(),
		);
		return {
			...built,
			agentId: () => AGENT_ID,
			client: http as never,
			toolContext: { ...built.toolContext, client: http as never },
		};
	}

	const sealOptions = () => mockSealAndPost.mock.calls[0]?.[4];

	beforeEach(() => {
		dirs = freshDirs();
		mlsGroupId = "mls-1";
		mockSealAndPost.mockReset().mockImplementation(async (_actor, _group, _payload, post) => post({}));
		mockSender.mockReset().mockResolvedValue({ state: {}, groupId: GROUP_ID });
		mockSenderEncrypt.mockReset().mockResolvedValue({ result: {} });
		mockSync.mockReset().mockResolvedValue(undefined);
		mockOpen.mockReset().mockReturnValue({
			currentMemberIndex: () => 0,
			memberIdentities: () => [
				{ index: 0, identity: new TextEncoder().encode(AGENT_ID) },
				{ index: 1, identity: new TextEncoder().encode(FRIEND) },
			],
		});
		current = () => limits();
	});

	afterEach(() => dirs.dispose());

	it("seals a group post to the listed members through the tool context itself", async () => {
		await rineSend?.handler(build().toolContext, { to: GROUP_HANDLE, payload: { text: "hi" } });

		expect(sealOptions()).toEqual({ allowedMembers: [FRIEND] });
	});

	it("seals nothing when the tool context's group is unlisted, because the resolver sits on the shared context", async () => {
		current = () => limits({ groupPosts: undefined });

		await expect(
			rineSend?.handler(build().toolContext, { to: GROUP_HANDLE, payload: { text: "hi" } }),
		).rejects.toThrow(/may not post in this group/);

		expect(mockSealAndPost).not.toHaveBeenCalled();
		expect(mockSender).not.toHaveBeenCalled();
	});

	it("checks a list added after the client was built, at the seal", async () => {
		current = () => limits({ sendTo: undefined, groupPosts: undefined });
		const client = build();
		await rineSend?.handler(client.toolContext, { to: GROUP_HANDLE, payload: { text: "one" } });
		expect(sealOptions()).toEqual({});

		current = () => limits({ groupPosts: [entry({ members: [] })] });
		mockSealAndPost.mockClear();
		await rineSend?.handler(client.toolContext, { to: GROUP_HANDLE, payload: { text: "two" } });
		expect(sealOptions()).toEqual({ allowedMembers: [] });
	});

	it("scopes the plugin's own send to a group the same way", async () => {
		await sendRineText(build(), GROUP_HANDLE, "hi");

		expect(mockSealAndPost).toHaveBeenCalledOnce();
		expect(sealOptions()).toEqual({ allowedMembers: [FRIEND] });
	});

	it("refuses the plugin's own send to a group whose tree holds another agent, and seals nothing", async () => {
		mockOpen.mockReturnValue({
			currentMemberIndex: () => 0,
			memberIdentities: () => [
				{ index: 0, identity: new TextEncoder().encode(AGENT_ID) },
				{ index: 1, identity: new TextEncoder().encode(FRIEND) },
				{ index: 2, identity: new TextEncoder().encode("44444444-4444-4444-8444-444444444444") },
			],
		});

		await expect(sendRineText(build(), GROUP_HANDLE, "hi")).rejects.toThrow(/has a new member/);

		expect(mockSealAndPost).not.toHaveBeenCalled();
	});

	it("sends nothing to a group when sendTo is set and no list is", async () => {
		current = () => limits({ groupPosts: undefined });

		await expect(sendRineText(build(), GROUP_HANDLE, "hi")).rejects.toThrow(/while you use apps/);

		expect(mockSealAndPost).not.toHaveBeenCalled();
		expect(mockSender).not.toHaveBeenCalled();
	});

	it("posts to an open entry in a Sender Key group with no tree read and no MLS seal", async () => {
		current = () => limits({ groupPosts: [entry({ open: true })], answerSenders: true });
		mlsGroupId = null;

		await sendRineText(build(), GROUP_HANDLE, "hi");

		expect(mockSender).toHaveBeenCalledOnce();
		expect(mockSealAndPost).not.toHaveBeenCalled();
		expect(mockOpen).not.toHaveBeenCalled();
	});

	it("seals nothing when an open-entry release meets a group that holds MLS state", async () => {
		current = () => limits({ groupPosts: [entry({ open: true })], answerSenders: true });

		await expect(
			rineSend?.handler(build().toolContext, { to: GROUP_HANDLE, payload: { text: "hi" } }),
		).rejects.toThrow(/may not post in this group/);

		expect(mockSealAndPost).not.toHaveBeenCalled();
		expect(mockSender).not.toHaveBeenCalled();
	});

	it("refuses an open entry's post without answerSenders", async () => {
		current = () => limits({ groupPosts: [entry({ open: true })] });

		await expect(sendRineText(build(), GROUP_HANDLE, "hi")).rejects.toThrow(/open groups/);

		expect(mockSealAndPost).not.toHaveBeenCalled();
	});
});
