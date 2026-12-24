import { noMlsStateError } from "@rine-network/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RineClient } from "../src/rine-client.js";
import type { GroupPostEntry } from "../src/types.js";

const mockSync = vi.fn();
const mockOpen = vi.fn();
const mockInvites = vi.fn();

vi.mock("@rine-network/core", async (importOriginal) => {
	const orig = await importOriginal<typeof import("@rine-network/core")>();
	return {
		...orig,
		syncMlsGroup: (...a: unknown[]) => mockSync(...a),
		openMlsGroup: (...a: unknown[]) => mockOpen(...a),
		listMyInvites: (...a: unknown[]) => mockInvites(...a),
	};
});

const { groupFactsFor, joinFactsFor } = await import("../src/group-post-facts.js");

const SELF = "11111111-1111-4111-8111-111111111111";
const FRIEND = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const GROUP_ID = "44444444-4444-4444-8444-444444444444";
const HANDLE = "#supply-chain@acme.rine.network";

const entry = (over: Partial<GroupPostEntry> = {}): GroupPostEntry => ({
	groupId: GROUP_ID,
	handle: HANDLE,
	mode: "allowed",
	join: false,
	open: false,
	members: [FRIEND],
	...over,
});

const ascii = (id: string): Uint8Array => new TextEncoder().encode(id);

/** A tree as the native handle reports it: every leaf with its credential identity. */
function tree(leaves: Uint8Array[]) {
	return {
		currentMemberIndex: () => 0,
		memberIdentities: () => leaves.map((identity, index) => ({ index, identity })),
	};
}

const paths: string[] = [];
let groupRow: Record<string, unknown>;

function client(): RineClient {
	return {
		client: {
			get: vi.fn(async (path: string) => {
				paths.push(path);
				if (path === `/groups/${GROUP_ID}`) return groupRow;
				throw new Error(`unexpected GET ${path}`);
			}),
		},
		dir: { path: "/tmp/oc-facts", shown: "/tmp/oc-facts" },
		agentId: () => SELF,
	} as unknown as RineClient;
}

beforeEach(() => {
	paths.length = 0;
	mockSync.mockReset().mockResolvedValue(undefined);
	mockOpen.mockReset();
	mockInvites.mockReset();
	groupRow = {
		id: GROUP_ID,
		handle: HANDLE,
		enrollment_policy: "closed",
		mls_group_id: "mls-1",
		mls_pending: false,
	};
});

describe("groupFactsFor", () => {
	it("reports a tree of only the listed members as within, after a sync of that one group", async () => {
		mockOpen.mockReturnValue(tree([ascii(SELF), ascii(FRIEND)]));

		const facts = await groupFactsFor(client())(entry());

		expect(facts).toEqual({ enrollmentPolicy: "closed", mls: true, hasState: true, treeWithin: true });
		expect(mockSync).toHaveBeenCalledWith("/tmp/oc-facts", SELF, GROUP_ID, expect.anything());
		expect(mockSync.mock.invocationCallOrder[0]).toBeLessThan(mockOpen.mock.invocationCallOrder[0] ?? 0);
	});

	it("reports a tree with one leaf outside the list as not within, and never reads the server roster", async () => {
		mockOpen.mockReturnValue(tree([ascii(SELF), ascii(FRIEND), ascii(STRANGER)]));

		const facts = await groupFactsFor(client())(entry());

		expect(facts.treeWithin).toBe(false);
		expect(paths).toEqual([`/groups/${GROUP_ID}`]);
	});

	it("counts a leaf that names no agent as outside the list", async () => {
		mockOpen.mockReturnValue(tree([ascii(SELF), new Uint8Array([0xff, 0x00])]));

		await expect(groupFactsFor(client())(entry())).resolves.toMatchObject({ treeWithin: false });
	});

	it("reports no local state when the agent holds none", async () => {
		mockOpen.mockImplementation(() => {
			throw noMlsStateError(GROUP_ID);
		});

		await expect(groupFactsFor(client())(entry())).resolves.toMatchObject({ mls: true, hasState: false });
	});

	it("lets a failing sync or an unexpected open error reach the caller", async () => {
		mockSync.mockRejectedValue(new Error("sync failed"));
		await expect(groupFactsFor(client())(entry())).rejects.toThrow("sync failed");
		mockSync.mockResolvedValue(undefined);
		mockOpen.mockImplementation(() => {
			throw new Error("store corrupt");
		});
		await expect(groupFactsFor(client())(entry())).rejects.toThrow("store corrupt");
	});

	it("reads a Sender Key group as not MLS without syncing", async () => {
		groupRow = { ...groupRow, mls_group_id: null };

		await expect(groupFactsFor(client())(entry())).resolves.toMatchObject({ mls: false, treeWithin: false });
		expect(mockSync).not.toHaveBeenCalled();
	});

	it("reports an open enrolment as it is", async () => {
		groupRow = { ...groupRow, enrollment_policy: "open" };
		mockOpen.mockReturnValue(tree([ascii(SELF)]));

		await expect(groupFactsFor(client())(entry())).resolves.toMatchObject({ enrollmentPolicy: "open" });
	});

	it("does not trust a group row whose handle is not the listed one", async () => {
		groupRow = { ...groupRow, handle: "#other@acme.rine.network" };

		await expect(groupFactsFor(client())(entry())).resolves.toMatchObject({ mls: false });
		expect(mockSync).not.toHaveBeenCalled();
	});
});

describe("joinFactsFor", () => {
	it("finds an invitation to the listed group and reads its enrolment", async () => {
		mockInvites.mockResolvedValue([{ group_id: GROUP_ID.toUpperCase(), status: "invited" }]);

		await expect(joinFactsFor(client())(entry({ join: true }))).resolves.toEqual({
			invited: true,
			enrollmentPolicy: "closed",
		});
	});

	it("ignores an invitation to another group and a request that is not an invitation", async () => {
		mockInvites.mockResolvedValue([
			{ group_id: STRANGER, status: "invited" },
			{ group_id: GROUP_ID, status: "pending" },
		]);

		await expect(joinFactsFor(client())(entry({ join: true }))).resolves.toMatchObject({ invited: false });
		expect(paths).toEqual([]);
	});

	it("reads an unreadable group row as no enrolment, and skips the read for an open entry", async () => {
		mockInvites.mockResolvedValue([{ group_id: GROUP_ID, status: "invited" }]);
		groupRow = undefined as never;
		const unreadable = client();
		(unreadable.client.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("403"));

		await expect(joinFactsFor(unreadable)(entry({ join: true }))).resolves.toEqual({
			invited: true,
			enrollmentPolicy: undefined,
		});
		await expect(joinFactsFor(client())(entry({ join: true, open: true }))).resolves.toMatchObject({
			invited: true,
		});
		expect(paths).toEqual([]);
	});
});
