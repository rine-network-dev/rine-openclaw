import { getRuntimeConfig } from "openclaw/plugin-sdk/runtime-config-snapshot";
import type { ToolContext } from "@rine-network/mcp/tools";
import { resolveRineConfigFromCfg } from "./config.js";
import type { Limits } from "./group-post-guard.js";
import type { RineConfig } from "./types.js";

/** Reads the limit keys as the host holds them now. Injectable so a test can move the limits between calls. */
export type ReadLimits = () => Limits;

/**
 * The limits in force at this moment. A client is built once, but the operator can change
 * `channels.rine` while the gateway runs; reading the host's live config at each call means a
 * post the operator has since narrowed is checked against the narrower limit.
 */
export const readLiveConfig = (): RineConfig => resolveRineConfigFromCfg(getRuntimeConfig());

/**
 * The seal-time answer to "which readers may a post to this group reach". Keys absent: any (today's
 * behaviour). Otherwise only a listed group with mode `allowed`: its member list for a closed one,
 * Sender Keys for one marked open when `answerSenders` is set, and nothing else. A config that
 * cannot be read refuses.
 */
export function groupScopeFrom(read: ReadLimits): NonNullable<ToolContext["groupPostScope"]> {
	return (groupId) => {
		try {
			const limits = read();
			if (limits.sendTo === undefined && limits.groupPosts === undefined) return "any";
			const entry = limits.groupPosts?.find((e) => e.groupId === groupId.toLowerCase());
			if (!entry || entry.mode !== "allowed") return "refuse";
			if (entry.open) return limits.answerSenders ? "senderKey" : "refuse";
			return { members: entry.members };
		} catch {
			return "refuse";
		}
	};
}
