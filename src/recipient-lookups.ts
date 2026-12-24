import type { MessageRead } from "@rine-network/core";
import { groupFactsFor, joinFactsFor } from "./group-post-facts.js";
import type { Lookups } from "./recipient-guard.js";
import type { RineClient } from "./rine-client.js";

/** The lookups the guard makes against the rine API, signed in as the agent the client holds. */
export function lookupsFor(client: RineClient): Lookups {
	return {
		messageSender: async (messageId) => {
			const row = (await client.client.get(`/messages/${messageId}`)) as MessageRead;
			return row.sender_handle?.toLowerCase();
		},
		groupFacts: groupFactsFor(client),
		joinFacts: joinFactsFor(client),
	};
}
