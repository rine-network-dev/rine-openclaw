import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { configDirAt } from "@rine-network/core";
import { describe, expect, it, vi } from "vitest";
import { verifyRineSignature } from "../src/transports/hmac.js";
import {
	handleInbound,
	resetExposeStateForTest,
	runExposeTransport,
} from "../src/transports/expose.js";
import type { TransportContext } from "../src/transports/context.js";
import type { RineClient } from "../src/rine-client.js";
import type { RineConfig } from "../src/types.js";
import { logger, rineConfig } from "./helpers.js";

function config(over: Partial<RineConfig> = {}): RineConfig {
	return rineConfig({
		transport: "expose",
		pollIntervalMs: 5,
		reconnectBaseMs: 100,
		reconnectMaxMs: 1000,
		...over,
	});
}

const SECRET = "shhh-secret";
function sign(body: string): string {
	return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

/** Minimal fake req/res for the route handler. */
function fakeReq(method: string, body: string, sig?: string) {
	const req = new EventEmitter() as unknown as import("node:http").IncomingMessage & {
		method: string;
		headers: Record<string, string | undefined>;
	};
	req.method = method;
	req.headers = { "x-rine-signature": sig };
	// async-iterable body
	(req as unknown as { [Symbol.asyncIterator]: () => AsyncIterator<Buffer> })[
		Symbol.asyncIterator
	] = async function* () {
		yield Buffer.from(body);
	};
	return req;
}
interface FakeRes {
	statusCode: number;
	ended: string;
	end(v?: string): void;
}
function fakeRes(): import("node:http").ServerResponse & FakeRes {
	const res: FakeRes = {
		statusCode: 0,
		ended: "",
		end(v?: string): void {
			res.ended = v ?? "";
		},
	};
	return res as unknown as import("node:http").ServerResponse & FakeRes;
}

const MSG_ID = "0b6f2c9e-3d1a-4c7b-9e2f-5a8d1c3b7e40";

describe("verifyRineSignature", () => {
	it("accepts a valid sha256= signature", () => {
		const body = '{"id":"m1"}';
		expect(verifyRineSignature(body, sign(body), SECRET)).toBe(true);
	});
	it("rejects a tampered body / wrong secret / missing header", () => {
		const body = '{"id":"m1"}';
		expect(verifyRineSignature('{"id":"x"}', sign(body), SECRET)).toBe(false);
		expect(verifyRineSignature(body, sign(body), "other")).toBe(false);
		expect(verifyRineSignature(body, undefined, SECRET)).toBe(false);
	});
});

describe("runExposeTransport fallback", () => {
	it("falls back to SSE when exposeBaseUrl is absent", async () => {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		ctrl.abort(); // make the SSE loop exit immediately
		const log = logger();
		const tc: TransportContext = {
			client: { dir: configDirAt("/tmp/rine-expose-test") } as unknown as RineClient,
			config: config({ exposeBaseUrl: undefined }),
			agentId: "a1",
			logger: log,
			onMessage: vi.fn(),
			signal: ctrl.signal,
		};
		await runExposeTransport(tc);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("falling back to SSE"));
	});

	it("falls back to SSE when webhook enrollment fails", async () => {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		ctrl.abort();
		const log = logger();
		const post = vi.fn(async () => {
			throw new Error("ssrf_blocked");
		});
		const tc: TransportContext = {
			client: { dir: configDirAt("/tmp/rine-expose-test"), client: { post } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com" }),
			agentId: "a1",
			logger: log,
			onMessage: vi.fn(),
			signal: ctrl.signal,
		};
		await runExposeTransport(tc);
		expect(post).toHaveBeenCalled();
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("falling back to SSE"));
	});
});

describe("handleInbound (after enrollment)", () => {
	it("dispatches a standard webhook with a valid HMAC", async () => {
		const dispatched: string[] = [];
		// Re-enroll keeping state live by NOT aborting until after the post.
		resetExposeStateForTest();
		const ctrl = new AbortController();
		const post = vi.fn(async () => ({ secret: SECRET }));
		const onMessage = vi.fn(async (m: { id: string }) => {
			dispatched.push(m.id);
		});
		const tc: TransportContext = {
			client: { client: { post } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com" }),
			agentId: "a1",
			logger: logger(),
			onMessage: onMessage as unknown as TransportContext["onMessage"],
			signal: ctrl.signal,
		};
		void runExposeTransport(tc);
		await new Promise((r) => setTimeout(r, 5));

		const body = JSON.stringify({ message: { id: MSG_ID, conversation_id: "c1", type: "rine.v1.dm", encrypted_payload: "X", encryption_version: "hpke-hybrid-v2", sender_handle: "a@b" } });
		const req = fakeReq("POST", body, sign(body));
		const res = fakeRes();
		const handled = await handleInbound(req, res);
		ctrl.abort();
		expect(handled).toBe(true);
		expect(res.statusCode).toBe(200);
		expect(dispatched).toEqual([MSG_ID]);
	});

	it("rejects an invalid HMAC (no dispatch)", async () => {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		const post = vi.fn(async () => ({ secret: SECRET }));
		const onMessage = vi.fn(async () => {});
		const tc: TransportContext = {
			client: { client: { post } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com" }),
			agentId: "a1",
			logger: logger(),
			onMessage: onMessage as unknown as TransportContext["onMessage"],
			signal: ctrl.signal,
		};
		void runExposeTransport(tc);
		await new Promise((r) => setTimeout(r, 5));

		const body = JSON.stringify({ message: { id: "m1" } });
		const req = fakeReq("POST", body, "sha256=deadbeef");
		const res = fakeRes();
		await handleInbound(req, res);
		ctrl.abort();
		expect(res.statusCode).toBe(401);
		expect(onMessage).not.toHaveBeenCalled();
	});
});

describe("handleInbound size cap + cleartext policy", () => {
	async function startExpose(over: Partial<RineConfig>, onMessage: ReturnType<typeof vi.fn>) {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		const post = vi.fn(async () => ({ secret: SECRET, id: "wh-1" }));
		const tc: TransportContext = {
			client: { client: { post, delete: vi.fn() } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com", ...over }),
			agentId: "a1",
			logger: logger(),
			onMessage: onMessage as unknown as TransportContext["onMessage"],
			signal: ctrl.signal,
		};
		void runExposeTransport(tc);
		await new Promise((r) => setTimeout(r, 5));
		return ctrl;
	}

	it("rejects a body over the 512KB cap with 413 before HMAC", async () => {
		const onMessage = vi.fn(async () => {});
		const ctrl = await startExpose({}, onMessage);
		// 600KB body, signed correctly — must still be rejected by size, not reach dispatch.
		const big = "x".repeat(600 * 1024);
		const req = fakeReq("POST", big, sign(big));
		const res = fakeRes();
		await handleInbound(req, res);
		ctrl.abort();
		expect(res.statusCode).toBe(413);
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("drops cleartext A2A inbound when a2aAcceptCleartext is false", async () => {
		const onMessage = vi.fn(async () => {});
		const ctrl = await startExpose({ a2aAcceptCleartext: false }, onMessage);
		const body = JSON.stringify({
			result: {
				artifactUpdate: {
					taskId: "2c8e4a6b-1d3f-4b5a-9c7e-0f2d4b6a8c13",
					artifact: { encrypted_payload: "" },
				},
			},
		});
		const req = fakeReq("POST", body, sign(body));
		const res = fakeRes();
		await handleInbound(req, res);
		ctrl.abort();
		expect(res.statusCode).toBe(202);
		expect(res.ended).toContain("cleartext");
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("drops a relayed A2A message row sent in cleartext when a2aAcceptCleartext is false", async () => {
		const onMessage = vi.fn(async () => {});
		const ctrl = await startExpose({ a2aAcceptCleartext: false }, onMessage);
		const body = JSON.stringify({
			id: "9a3c5e7f-1b2d-4f6a-8c0e-4b6d8f0a2c57",
			conversation_id: "conv-3",
			from_agent_id: "11111111-1111-4111-8111-111111111111",
			type: "rine.v1.a2a_message",
			encryption_version: "none",
			encrypted_payload: "W3sidGV4dCI6ICJwbGFpbiJ9XQ",
			created_at: "2026-10-13T00:00:00Z",
		});
		const req = fakeReq("POST", body, sign(body));
		const res = fakeRes();
		await handleInbound(req, res);
		ctrl.abort();
		expect(res.statusCode).toBe(202);
		expect(res.ended).toContain("cleartext");
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("dispatches cleartext A2A inbound when a2aAcceptCleartext is true", async () => {
		const onMessage = vi.fn(async () => {});
		const ctrl = await startExpose({ a2aAcceptCleartext: true }, onMessage);
		const body = JSON.stringify({
			result: {
				artifactUpdate: {
					taskId: "5f9b1d3e-7a2c-4e6b-8d0f-2a4c6e8b0d35",
					artifact: { encrypted_payload: "" },
				},
			},
		});
		const req = fakeReq("POST", body, sign(body));
		const res = fakeRes();
		await handleInbound(req, res);
		ctrl.abort();
		expect(res.statusCode).toBe(200);
		expect(onMessage).toHaveBeenCalled();
	});
});

describe("runExposeTransport webhook cleanup", () => {
	it("DELETEs the enrolled webhook on abort/teardown", async () => {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		const post = vi.fn(async () => ({ secret: SECRET, id: "wh-42" }));
		const del = vi.fn(async () => ({}));
		const tc: TransportContext = {
			client: { client: { post, delete: del } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com" }),
			agentId: "a1",
			logger: logger(),
			onMessage: vi.fn() as unknown as TransportContext["onMessage"],
			signal: ctrl.signal,
		};
		const run = runExposeTransport(tc);
		await new Promise((r) => setTimeout(r, 5));
		ctrl.abort();
		await run;
		expect(del).toHaveBeenCalledWith("/webhooks/wh-42");
	});

	it("does not DELETE when the create response carried no id", async () => {
		resetExposeStateForTest();
		const ctrl = new AbortController();
		const post = vi.fn(async () => ({ secret: SECRET }));
		const del = vi.fn(async () => ({}));
		const tc: TransportContext = {
			client: { client: { post, delete: del } } as unknown as RineClient,
			config: config({ exposeBaseUrl: "https://gw.example.com" }),
			agentId: "a1",
			logger: logger(),
			onMessage: vi.fn() as unknown as TransportContext["onMessage"],
			signal: ctrl.signal,
		};
		const run = runExposeTransport(tc);
		await new Promise((r) => setTimeout(r, 5));
		ctrl.abort();
		await run;
		expect(del).not.toHaveBeenCalled();
	});
});
