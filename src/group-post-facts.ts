import {
	type GroupRead,
	groupAcceptsMlsSendOnly,
	isNoMlsStateError,
	listMyInvites,
	openMlsGroup,
	syncMlsGroup,
	treeIsWithin,
} from "@rine-network/core";
import type { FactsOf, JoinFacts } from "./group-post-guard.js";
import type { RineClient } from "./rine-client.js";
import type { GroupPostEntry } from "./types.js";

function actingAgent(rc: RineClient): string {
	const agentId = rc.agentId();
	if (!agentId) throw new Error("rine: no agent identity to check this group with");
	return agentId;
}

const readGroup = (rc: RineClient, groupId: string): Promise<GroupRead> =>
	rc.client.get(`/groups/${groupId}`) as Promise<GroupRead>;

/**
 * The facts {@link decideGroupPost} needs, read now: the group row, then a sync of this one
 * group, then the tree this agent holds. The tree is what can read a post, so it is the only
 * list compared with `members`; the roster the server reports is never consulted. A read that
 * fails throws, and the caller stops the call.
 */
export function groupFactsFor(rc: RineClient): FactsOf {
	return async (entry: GroupPostEntry) => {
		const agentId = actingAgent(rc);
		const group = await readGroup(rc, entry.groupId);
		const none = { enrollmentPolicy: group.enrollment_policy, mls: false, hasState: false, treeWithin: false };
		// A row whose handle is not the one the operator listed for this id is not the group they meant.
		if (group.handle.toLowerCase() !== entry.handle || !groupAcceptsMlsSendOnly(group)) return none;
		await syncMlsGroup(rc.dir.path, agentId, entry.groupId, rc.client);
		try {
			const tree = openMlsGroup(rc.dir.path, agentId, entry.groupId);
			return { ...none, mls: true, hasState: true, treeWithin: treeIsWithin(tree, entry.members) };
		} catch (err) {
			if (isNoMlsStateError(err)) return { ...none, mls: true };
			throw err;
		}
	};
}

/**
 * The facts {@link decideGroupJoin} needs: whether an invitation to the group is waiting, and the
 * group's enrolment. A non-member may not be able to read the group row, which then reads as
 * `undefined`; an entry marked open does not need it.
 */
export function joinFactsFor(rc: RineClient): (entry: GroupPostEntry) => Promise<JoinFacts> {
	return async (entry) => {
		const invites = await listMyInvites(rc.client);
		const invited = invites.some(
			(row) => row.group_id.toLowerCase() === entry.groupId && row.status === "invited",
		);
		if (!invited || entry.open) return { invited, enrollmentPolicy: undefined };
		const group = await readGroup(rc, entry.groupId).catch(() => undefined);
		return { invited, enrollmentPolicy: group?.enrollment_policy };
	};
}
