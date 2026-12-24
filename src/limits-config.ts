import { REF_CLASS, classifyReference } from "@rine-network/core";
import type { GroupPostEntry, GroupPostMode } from "./types.js";

/**
 * Parsers for the three keys that limit what the agent may do: `sendTo`, `answerSenders` and
 * `groupPosts`. Each fails closed. A value that is present but unusable narrows the agent
 * (nobody, no groups) and never widens it back to "no limit", because an operator who wrote a
 * limit wrote it to hold.
 */

/** A full agent handle, `name@org.domain`. No group marker, no whitespace. */
const FULL_HANDLE = /^[^@\s#]+@[^@\s]+\.[^@\s]+$/;

export const isFullHandle = (v: string): boolean => FULL_HANDLE.test(v);

/** `undefined` when the key is absent; a (possibly empty) list of lower-cased full handles when present. */
export function asSendTo(v: unknown): string[] | undefined {
	if (v === undefined || v === null) return undefined;
	if (!Array.isArray(v)) return [];
	return v
		.filter((e): e is string => typeof e === "string")
		.map((e) => e.toLowerCase())
		.filter(isFullHandle);
}

function asMode(v: unknown): GroupPostMode {
	return v === "ask" || v === "allowed" ? v : "off";
}

function asEntry(v: unknown): GroupPostEntry | undefined {
	if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
	const row = v as Record<string, unknown>;
	if (typeof row.group_id !== "string" || row.group_id.trim() === "") return undefined;
	if (typeof row.handle !== "string" || classifyReference(row.handle) !== REF_CLASS.group) {
		return undefined;
	}
	const members = Array.isArray(row.members)
		? row.members.filter((m): m is string => typeof m === "string").map((m) => m.toLowerCase())
		: [];
	return {
		groupId: row.group_id.toLowerCase(),
		handle: row.handle.toLowerCase(),
		mode: asMode(row.mode),
		join: row.join === true,
		open: row.open === true,
		members,
	};
}

/** `undefined` when the key is absent; otherwise the usable entries (a non-list value gives none). */
export function asGroupPosts(v: unknown): GroupPostEntry[] | undefined {
	if (v === undefined || v === null) return undefined;
	if (!Array.isArray(v)) return [];
	return v.map(asEntry).filter((e): e is GroupPostEntry => e !== undefined);
}
