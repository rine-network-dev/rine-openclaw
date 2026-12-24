import { tools as mcpTools } from "@rine-network/mcp/tools";
import type { ToolDef } from "@rine-network/mcp/tools";
import type { Verdict } from "./group-post-guard.js";
import { decideReply, decideSend, failClosed } from "./recipient-guard.js";
import { lookupsFor } from "./recipient-lookups.js";
import type { RineClient } from "./rine-client.js";
import type { RineInbound } from "./types.js";

/** Stop an outbound call the operator's limits refuse; the error's message is the sentence the reader is shown. */
function refuseIfStopped(verdict: Verdict): void {
	if (!verdict.allow) throw new Error(verdict.reason);
}

function toolByName(name: string, all: ToolDef[] = mcpTools): ToolDef {
	const def = all.find((t) => t.name === name);
	if (!def) {
		throw new Error(`rine: required mcp tool "${name}" not found — version skew`);
	}
	return def;
}

/**
 * Route an agent reply back out as a rine message, reusing the lifted `rine_reply`
 * handler (E2EE encrypt + POST /messages/{id}/reply, auto-routed to the original
 * sender, conversation_id preserved). No crypto/HTTP reimplemented.
 */
export async function sendRineReply(
	client: RineClient,
	inbound: RineInbound,
	text: string,
	type: string,
): Promise<unknown> {
	const reply = toolByName("rine_reply");
	const verdict = await failClosed(() => decideReply(client.readLimits(), inbound));
	refuseIfStopped(verdict);
	// `rine_reply` mirrors the inbound type unless told otherwise, so the type is explicit.
	return reply.handler(client.toolContext, {
		message_id: inbound.id,
		payload: { text },
		type,
	});
}

/**
 * Active send of an agent reply/message to an arbitrary rine target, reusing the
 * lifted `rine_send` handler (E2EE encrypt + POST /messages). Backs the channel
 * `outbound.sendText` adapter so OpenClaw's generic `send` message-action resolves
 * and delivers (without this the channel had no outbound surface — the agent's
 * generic send failed with `Unknown target … for rine`).
 *
 * `agent` (the sending agent, by name, handle or UUID) is passed only when configured;
 * without it `rine_send` falls back to `RINE_AGENT`, then to the agent the config dir
 * holds; the plugin signs in as that agent only, and the server refuses a call that
 * names another. It was spelled `from`
 * here until the rename; `rine_send` still reads that word from a stale caller, but
 * nothing in this plugin writes it.
 */
export async function sendRineText(
	client: RineClient,
	to: string,
	text: string,
	agent?: string,
): Promise<{ messageId: string }> {
	const send = toolByName("rine_send");
	// No tool hook sees this call, so it is judged here, with no turn to answer: the answer
	// rule belongs to a model's tool call that a claimed run can tie to its turn.
	const verdict = await failClosed(() =>
		decideSend(client.readLimits(), to, undefined, lookupsFor(client)),
	);
	refuseIfStopped(verdict);
	const res = (await send.handler(client.toolContext, {
		to,
		payload: { text },
		...(agent ? { agent } : {}),
	})) as { id?: string; message_id?: string } | undefined;
	return { messageId: res?.id ?? res?.message_id ?? "unknown" };
}
