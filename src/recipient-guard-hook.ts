import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { readRineIdentity } from "./config.js";
import { ALLOW } from "./group-post-guard.js";
import { readLiveConfig } from "./live-config.js";
import { type Lookups, decideCall, failClosed, limitsActive } from "./recipient-guard.js";
import { lookupsFor } from "./recipient-lookups.js";
import { buildRineClient } from "./rine-client.js";
import { claimedTurn } from "./tool-answers.js";
import type { RineConfig } from "./types.js";

/** What the hook reads and asks; each part is replaceable so a test can run it without a host. */
export interface RecipientGuardDeps {
	readConfig: () => RineConfig;
	lookups: (config: RineConfig) => Lookups;
}

const defaultDeps: RecipientGuardDeps = {
	readConfig: readLiveConfig,
	lookups: (config) => {
		const creds = readRineIdentity(config);
		if (!creds.auth) throw new Error("rine: no agent identity to check this call with");
		return lookupsFor(buildRineClient(creds, undefined, readLiveConfig));
	},
};

/**
 * Hold the agent to the operator's limits on who it may reach, in front of every rine tool call.
 *
 * It is a handler of its own and not a branch of the repeat-send guard, because the two fail
 * in opposite directions. The repeat-send guard allows a call when it breaks, so that a defect
 * does not stop the agent sending. This one blocks: a limit that lets a call through whenever
 * the check fails is not a limit. Every path to a block, a refusal, a thrown lookup or a config
 * that cannot be read, ends in `{ block: true }`.
 *
 * It does not need a run id, unlike the repeat-send guard: a call from a run the host did not
 * tell us about is still judged. The run id only decides the answer rule. A tool call gets the
 * "answer the sender" exception only when its run is bound to a turn (`claimedTurn`), which
 * needs the operator's `hooks.allowConversationAccess` opt-in; without it the exception never
 * applies and `sendTo` is the whole list.
 *
 * Registered through `registerCapabilities`, so it lands in the discovery registry the host's
 * hook runner is built from.
 */
export function registerRecipientGuard(
	api: OpenClawPluginApi,
	deps: RecipientGuardDeps = defaultDeps,
): void {
	api.on("before_tool_call", async (event, ctx) => {
		if (!event.toolName.startsWith("rine_")) return undefined;
		const verdict = await failClosed(async () => {
			const config = deps.readConfig();
			if (!limitsActive(config)) return ALLOW;
			const answers = claimedTurn(ctx.sessionKey ?? "", event.runId ?? ctx.runId)?.answers;
			let built: Lookups | undefined;
			const lookups = (): Lookups => (built ??= deps.lookups(config));
			return decideCall(config, { tool: event.toolName, params: event.params }, answers, {
				messageSender: (id) => lookups().messageSender(id),
				groupFacts: (entry) => lookups().groupFacts(entry),
				joinFacts: (entry) => lookups().joinFacts(entry),
			});
		});
		return verdict.allow ? undefined : { block: true, blockReason: verdict.reason };
	});
}
