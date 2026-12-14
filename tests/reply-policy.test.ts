import { describe, expect, it } from "vitest";
import { UNOPENED_VERDICT } from "@rine-network/core";
import { noAutoReplyReason, upstreamSilentPredicate } from "../src/reply-policy.js";
import type { RineInbound } from "../src/types.js";

describe("noAutoReplyReason for a platform notice", () => {
	const notice = { ...UNOPENED_VERDICT, senderClass: "system_notice" } as const;

	it("test_noAutoReplyReason_when_verdict_is_system_notice_then_no_route_whatever_the_type", () => {
		for (const type of ["rine.v1.dm", "rine.v1.status_update", "rine.v1.task_request"]) {
			const msg = { type } as RineInbound;
			expect(noAutoReplyReason(msg, { verdict: notice })).toBe("system notice — inform only");
		}
	});

	it("test_noAutoReplyReason_when_verdict_is_other_then_a_dm_is_still_answered", () => {
		const msg = { type: "rine.v1.dm" } as RineInbound;
		expect(noAutoReplyReason(msg, { verdict: UNOPENED_VERDICT })).toBeUndefined();
	});
});

// The peer floor is older than the release that verifiably exports `isSilentReplyPayloadText`,
// so the plugin must pick its upstream predicate by what the host actually exports.

const tokenOnly = (text: string) => text === "NO_REPLY";
const widest = (text: string) => text.includes("NO_REPLY");

describe("upstreamSilentPredicate", () => {
	it("prefers the payload predicate when the host exports it", () => {
		const pick = upstreamSilentPredicate({
			isSilentReplyPayloadText: widest,
			isSilentReplyText: tokenOnly,
		});
		expect(pick("thinking:\nNO_REPLY")).toBe(true);
	});

	it("falls back to the token-only predicate when the host lacks the payload one", () => {
		const pick = upstreamSilentPredicate({ isSilentReplyText: tokenOnly });
		expect(pick("NO_REPLY")).toBe(true);
		expect(pick("thinking:\nNO_REPLY")).toBe(false);
	});
});
