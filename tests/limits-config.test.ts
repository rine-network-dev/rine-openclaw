import { describe, expect, it } from "vitest";
import { resolveRineConfig, resolveRineConfigFromCfg } from "../src/config.js";

const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const row = (over: Record<string, unknown> = {}) => ({
	group_id: GROUP_ID.toUpperCase(),
	handle: "#Supply-Chain@acme.rine.network",
	mode: "allowed",
	join: true,
	open: false,
	members: ["22222222-2222-4222-8222-222222222222".toUpperCase()],
	...over,
});

describe("the limit keys", () => {
	it("are absent by default, which means no limit", () => {
		const c = resolveRineConfig({});
		expect(c.sendTo).toBeUndefined();
		expect(c.groupPosts).toBeUndefined();
		expect(c.answerSenders).toBe(false);
	});

	it("read sendTo as lower-cased full handles, where an empty list is a limit of nobody", () => {
		expect(resolveRineConfig({ sendTo: ["Alice@Acme.rine.network"] }).sendTo).toEqual(["alice@acme.rine.network"]);
		expect(resolveRineConfig({ sendTo: [] }).sendTo).toEqual([]);
	});

	it("drop a sendTo entry that is not a full handle, and never widen to everyone", () => {
		const c = resolveRineConfig({
			sendTo: ["*", "@acme.rine.network", "alice@acme", "#ops@acme.rine.network", "11111111-1111-4111-8111-111111111111", 7],
		});
		expect(c.sendTo).toEqual([]);
	});

	it("read a sendTo that is not a list as nobody", () => {
		expect(resolveRineConfig({ sendTo: "alice@acme.rine.network" }).sendTo).toEqual([]);
		expect(resolveRineConfig({ sendTo: "*" }).sendTo).toEqual([]);
	});

	it("take answerSenders only when it is the boolean true", () => {
		expect(resolveRineConfig({ answerSenders: true }).answerSenders).toBe(true);
		expect(resolveRineConfig({ answerSenders: "true" }).answerSenders).toBe(false);
	});

	it("read groupPosts rows into lower-cased entries", () => {
		expect(resolveRineConfig({ groupPosts: [row()] }).groupPosts).toEqual([
			{
				groupId: GROUP_ID,
				handle: "#supply-chain@acme.rine.network",
				mode: "allowed",
				join: true,
				open: false,
				members: ["22222222-2222-4222-8222-222222222222"],
			},
		]);
	});

	it("turn an unknown mode into off, and drop a row with no group id or no group handle", () => {
		const c = resolveRineConfig({
			groupPosts: [row({ mode: "yes" }), row({ group_id: "" }), row({ handle: "supply@acme" }), "x", null],
		});
		expect(c.groupPosts).toHaveLength(1);
		expect(c.groupPosts?.[0]?.mode).toBe("off");
	});

	it("read a groupPosts value that is not a list as no groups", () => {
		expect(resolveRineConfig({ groupPosts: { group_id: GROUP_ID } }).groupPosts).toEqual([]);
	});

	it("merge from the channel block over the plugin entry's config", () => {
		const c = resolveRineConfigFromCfg({
			plugins: { entries: { rine: { config: { sendTo: ["a@acme.rine.network"], answerSenders: true } } } },
			channels: { rine: { sendTo: ["b@acme.rine.network"] } },
		});
		expect(c.sendTo).toEqual(["b@acme.rine.network"]);
		expect(c.answerSenders).toBe(true);
	});
});
