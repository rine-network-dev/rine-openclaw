import {
	type ConfigDir,
	DEFAULT_PROFILE,
	type OperatorPin,
	type ResolvedAuth,
	getProfile,
	resolveApiUrl,
	configDirAt,
	resolveAuth,
	resolveConfigDir,
	resolveOwnerDir,
} from "@rine-network/core";
import { CHANNEL_ID, SETASIDE_SWEEP_INTERVAL_MS } from "./constants.js";
import { asGroupPosts, asSendTo } from "./limits-config.js";
import type { RineConfig, RinePaymentsConfig } from "./types.js";

const DEFAULTS = {
	transport: "sse",
	pollIntervalMs: 60_000,
	reconnectBaseMs: 3_000,
	reconnectMaxMs: 300_000,
	// Imported, never retyped: the sweep's own module owns this number and the
	// comment explaining it, and `hermes_rine._setaside` is pinned against it.
	setasideSweepIntervalMs: SETASIDE_SWEEP_INTERVAL_MS,
	a2aAcceptCleartext: true,
} as const;

function asString(v: unknown): string | undefined {
	return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

function asNumber(v: unknown, fallback: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * A number that has to be positive to mean anything.
 *
 * 🔴 Separate from {@link asNumber} because zero and negatives are *valid
 * finite numbers* and would be taken: a sweep interval of `0` turns the retry
 * timer into a spin, and a negative one makes every tick due forever. The
 * manifest declares `minimum` so the host refuses it first, but this function is
 * the floor for the paths the manifest does not cover — a config record handed
 * in directly, and every call in this package's own tests. `hermes_rine`'s
 * `sweep_interval_seconds` falls back for the same reason and says the same
 * thing: a silently disabled retry reads exactly like the behaviour it replaced.
 */
function asPositiveNumber(v: unknown, fallback: number): number {
	const n = asNumber(v, fallback);
	return n > 0 ? n : fallback;
}

function asTransport(v: unknown): RineConfig["transport"] {
	return v === "expose" || v === "poll" || v === "sse" ? v : DEFAULTS.transport;
}

/**
 * Everyone when the key is absent. Fails closed like `sendTo`: a value that is present but
 * empty or unusable admits nobody.
 */
function asAllowFrom(v: unknown): string[] {
	if (v === undefined || v === null) return ["*"];
	if (!Array.isArray(v)) return [];
	return v.filter((e): e is string => typeof e === "string");
}

/**
 * The operator pin, or `null` when the block is absent or incomplete. Fleet writes an
 * explicit `null` when a tenant has no console seat. The classifier compares both
 * fields strictly, so a malformed value here can only ever fail to match; dropping it
 * keeps "no pin" and "unusable pin" the same state.
 */
function asOperatorPin(v: unknown): OperatorPin | null {
	const block = asRecord(v);
	const agentId = asString(block.agentId);
	const signingKey = asString(block.signingKey);
	const handle = asString(block.handle);
	if (agentId === undefined || signingKey === undefined) return null;
	return handle === undefined ? { agentId, signingKey } : { agentId, signingKey, handle };
}

/** Opt-in payments posture: auto-pay defaults OFF. */
function asPayments(v: unknown): RinePaymentsConfig {
	return { autoPay: asRecord(v).autoPay === true };
}

/** Resolve the typed config from a raw config record (or `{}`), applying defaults. */
export function resolveRineConfig(raw: Record<string, unknown> = {}): RineConfig {
	return {
		transport: asTransport(raw.transport),
		payments: asPayments(raw.payments),
		configDir: asString(raw.configDir),
		agentId: asString(raw.agentId),
		baseUrl: asString(raw.baseUrl),
		pollIntervalMs: asNumber(raw.pollIntervalMs, DEFAULTS.pollIntervalMs),
		reconnectBaseMs: asNumber(raw.reconnectBaseMs, DEFAULTS.reconnectBaseMs),
		reconnectMaxMs: asNumber(raw.reconnectMaxMs, DEFAULTS.reconnectMaxMs),
		setasideSweepIntervalMs: asPositiveNumber(
			raw.setasideSweepIntervalMs,
			DEFAULTS.setasideSweepIntervalMs,
		),
		exposeBaseUrl: asString(raw.exposeBaseUrl),
		a2aAcceptCleartext:
			typeof raw.a2aAcceptCleartext === "boolean"
				? raw.a2aAcceptCleartext
				: DEFAULTS.a2aAcceptCleartext,
		allowFrom: asAllowFrom(raw.allowFrom),
		sendTo: asSendTo(raw.sendTo),
		answerSenders: raw.answerSenders === true,
		groupPosts: asGroupPosts(raw.groupPosts),
		operator: asOperatorPin(raw.operator),
	};
}

function asRecord(v: unknown): Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Record<string, unknown>)
		: {};
}

/**
 * Resolve the typed config from a live OpenClawConfig (`api.config` / an outbound `ctx.cfg`).
 *
 * `channels.rine` is the documented, AUTHORITATIVE home for `transport`/`allowFrom`/etc. It is
 * not what ACTIVATES the plugin — `activation.onStartup` in the manifest is. The older wording
 * here called the block "activation-required", which named the wrong mechanism; what happens
 * to an enabled plugin whose config omits the block is a HOST question, answered on the
 * integration page, not a property of this resolver. This function answers it for its own
 * layer only: every field defaults, so an absent block resolves to a complete RineConfig.
 * `plugins.entries.rine.config` is merged underneath as a fallback for installs
 * that placed config there (both are validated against the same manifest schema). This
 * is the single source of truth for the notify service, the tool client, and the outbound
 * adapter — before, the service/tools read `api.pluginConfig` (`plugins.entries.rine.config`)
 * while outbound read `channels.rine`, so `channels.rine.transport` was silently ignored.
 */
export function resolveRineConfigFromCfg(cfg: unknown): RineConfig {
	const root = asRecord(cfg);
	const channelCfg = asRecord(asRecord(root.channels)[CHANNEL_ID]);
	const entryCfg = asRecord(asRecord(asRecord(root.plugins).entries)[CHANNEL_ID]).config;
	// The pin comes from the channel block alone: `plugins.entries.rine.config` is a
	// fallback for transport settings, and a trust anchor is not one of those.
	return resolveRineConfig({
		...asRecord(entryCfg),
		...channelCfg,
		operator: channelCfg.operator,
	});
}

export interface ResolvedIdentity {
	/**
	 * The runtime dir: agent keys, the runtime profile, the plugin's sidecars. Files go through
	 * `.path`, display through `.shown` (a project's `.rine` link, not its store entry).
	 */
	dir: ConfigDir;
	/** The owner dir: `root.key` and the recovery phrase. Only `rine_onboard` reads it; the runtime never does. */
	ownerDir: string;
	apiUrl: string;
	/** The principal this install signs in as; undefined until onboarding has written one. */
	auth: ResolvedAuth | undefined;
	pollUrl: string | undefined;
}

/**
 * Resolve the identity this install acts as from its runtime dir.
 *
 * The runtime dir follows core's resolution order ($RINE_CONFIG_DIR, then the nearest adoptable
 * project .rine, then ~/.config/rine) unless `cfg.configDir` overrides it; neither it nor the owner dir is threaded
 * through `process.env`. There is no credentials file: `resolveAuth` reads `profiles.json`
 * and the agent's key files. The runtime signs in as its agent whatever the owner dir
 * holds, so a `root.key` on the host never makes a tool call act as the org. A config dir
 * that holds only the retired `credentials.json` makes core throw its upgrade text, which
 * reaches the operator unchanged. No host keychain access, no token writes.
 */
export function readRineIdentity(cfg: RineConfig): ResolvedIdentity {
	const dir = cfg.configDir === undefined ? resolveConfigDir() : configDirAt(cfg.configDir);
	return {
		dir,
		ownerDir: resolveOwnerDir(dir),
		apiUrl: cfg.baseUrl ?? resolveApiUrl(),
		auth: resolveAuth({ configDir: dir.path, agentOnly: true }),
		pollUrl: getProfile(dir.path, DEFAULT_PROFILE)?.poll_url,
	};
}
