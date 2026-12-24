import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { describe, expect, it, vi } from "vitest";
import { type RecipientGuardDeps, registerRecipientGuard } from "../src/recipient-guard-hook.js";
import type { Lookups } from "../src/recipient-guard.js";
import { claimRun, closeTurn, openTurn } from "../src/tool-answers.js";
import { rineConfig } from "./helpers.js";

const ALICE = "alice@acme.rine.network";
const BOB = "bob@lab.rine.network";
const STRANGER_A = "carol@evil.rine.network";
const STRANGER_B = "dave@evil.rine.network";
const SESSION = "agent:a1:rine:direct:peer";

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

function hook(over: Partial<RecipientGuardDeps> = {}): Handler {
	let handler: Handler | undefined;
	const api = { on: (_name: string, h: Handler) => (handler = h) };
	const lookups: Lookups = {
		messageSender: vi.fn(async () => ALICE),
		groupFacts: vi.fn(async () => ({
			enrollmentPolicy: "closed",
			mls: true,
			hasState: true,
			treeWithin: true,
		})),
		joinFacts: vi.fn(async () => ({ invited: true, enrollmentPolicy: "closed" })),
	};
	registerRecipientGuard(api as unknown as OpenClawPluginApi, {
		readConfig: () => rineConfig({ sendTo: [ALICE] }),
		lookups: () => lookups,
		...over,
	});
	if (!handler) throw new Error("no before_tool_call handler registered");
	return handler;
}

const call = (toolName: string, params: Record<string, unknown>, runId?: string) =>
	[{ toolName, params, runId }, { sessionKey: SESSION, runId }] as const;
const blocked = { block: true, blockReason: expect.any(String) };

describe("recipient guard hook", () => {
	it("registers one before_tool_call handler", () => {
		const names: string[] = [];
		registerRecipientGuard({ on: (n: string) => names.push(n) } as unknown as OpenClawPluginApi);
		expect(names).toEqual(["before_tool_call"]);
	});

	it("lets a send to a listed handle through and blocks one to anybody else", async () => {
		const h = hook();
		await expect(h(...call("rine_send", { to: ALICE }))).resolves.toBeUndefined();
		await expect(h(...call("rine_send", { to: BOB }))).resolves.toEqual(blocked);
	});

	it("blocks a call whose decision throws", async () => {
		const h = hook({
			lookups: () => {
				throw new Error("no identity");
			},
		});
		await expect(h(...call("rine_pay", { message_id: "q1" }))).resolves.toEqual(blocked);
	});

	it("blocks a rine tool when the config cannot be read, and leaves other tools alone", async () => {
		const h = hook({
			readConfig: () => {
				throw new Error("config unreadable");
			},
		});
		await expect(h(...call("rine_whoami", {}))).resolves.toEqual(blocked);
		await expect(h(...call("web_search", {}))).resolves.toBeUndefined();
	});

	it("changes nothing when neither limit is set, and builds no lookups", async () => {
		const lookups = vi.fn();
		const h = hook({ readConfig: () => rineConfig(), lookups });
		await expect(h(...call("rine_send", { to: BOB }))).resolves.toBeUndefined();
		await expect(h(...call("rine_reply", { message_id: "m1" }))).resolves.toBeUndefined();
		expect(lookups).not.toHaveBeenCalled();
	});

	it("judges a call from a run the host never reported", async () => {
		const h = hook();
		await expect(h(...call("rine_send", { to: BOB }, undefined))).resolves.toEqual(blocked);
	});

	describe("the answer rule", () => {
		const desk = () => hook({ readConfig: () => rineConfig({ sendTo: [], answerSenders: true }) });

		it("lets a claimed run answer the sender of its own turn", async () => {
			const turn = openTurn(SESSION, "m-a", STRANGER_A);
			claimRun(SESSION, "run-a", "read message m-a");
			try {
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, "run-a"))).resolves.toBeUndefined();
				await expect(desk()(...call("rine_send", { to: BOB }, "run-a"))).resolves.toEqual(blocked);
			} finally {
				closeTurn(turn);
			}
		});

		it("gives a run that no turn claimed nothing, even while one turn is open alone", async () => {
			const turn = openTurn(SESSION, "m-a", STRANGER_A);
			try {
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, "run-x"))).resolves.toEqual(blocked);
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, undefined))).resolves.toEqual(blocked);
			} finally {
				closeTurn(turn);
			}
		});

		it("keeps the first stranger out of the second one's turn, and out once the first turn ends", async () => {
			const first = openTurn(SESSION, "m-a", STRANGER_A);
			const second = openTurn(SESSION, "m-b", STRANGER_B);
			claimRun(SESSION, "run-a", "read message m-a");
			claimRun(SESSION, "run-b", "read message m-b");
			try {
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, "run-b"))).resolves.toEqual(blocked);
				await expect(desk()(...call("rine_send", { to: STRANGER_B }, "run-b"))).resolves.toBeUndefined();
				closeTurn(first);
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, "run-b"))).resolves.toEqual(blocked);
			} finally {
				closeTurn(first);
				closeTurn(second);
			}
		});

		it("gives a turn with no authenticated direct sender nothing to answer", async () => {
			const turn = openTurn(SESSION, "m-g");
			claimRun(SESSION, "run-g", "read message m-g");
			try {
				await expect(desk()(...call("rine_send", { to: STRANGER_A }, "run-g"))).resolves.toEqual(blocked);
			} finally {
				closeTurn(turn);
			}
		});

		it("never applies without answerSenders", async () => {
			const turn = openTurn(SESSION, "m-a", STRANGER_A);
			claimRun(SESSION, "run-a", "read message m-a");
			try {
				const h = hook({ readConfig: () => rineConfig({ sendTo: [] }) });
				await expect(h(...call("rine_send", { to: STRANGER_A }, "run-a"))).resolves.toEqual(blocked);
			} finally {
				closeTurn(turn);
			}
		});
	});

	it("blocks a group post that the facts refuse and one whose read fails", async () => {
		const groupPosts = [
			{
				groupId: "33333333-3333-4333-8333-333333333333",
				handle: "#supply-chain@acme.rine.network",
				mode: "allowed" as const,
				join: false,
				open: false,
				members: [],
			},
		];
		const to = "#supply-chain@acme.rine.network";
		const readConfig = () => rineConfig({ sendTo: [ALICE], groupPosts });
		const ok = hook({ readConfig });
		await expect(ok(...call("rine_send", { to }))).resolves.toBeUndefined();
		const failing = hook({
			readConfig,
			lookups: () => ({
				messageSender: vi.fn(),
				joinFacts: vi.fn(),
				groupFacts: vi.fn(async () => {
					throw new Error("sync failed");
				}),
			}),
		});
		await expect(failing(...call("rine_send", { to }))).resolves.toEqual(blocked);
	});
});
