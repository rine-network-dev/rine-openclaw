import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordBoundDir, writeIdentityFile } from "@rine-network/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi, PluginLogger } from "openclaw/plugin-sdk/plugin-entry";
import { detectRineSetup } from "../setup.js";
import { readRineIdentity, resolveRineConfig } from "../src/config.js";
import { makeRineService } from "../src/service.js";
import { logger } from "./helpers.js";
import { seedRuntime } from "./identity.js";

let root: string;
let store: string;
let link: string;

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "rine-oc-link-")));
	const home = join(root, "home");
	store = join(home, ".config", "rine-ids", "bot");
	fs.mkdirSync(store, { recursive: true, mode: 0o700 });
	fs.writeFileSync(join(store, "profiles.json"), "{}");
	writeIdentityFile(store, { home: store, created_at: "2026-11-21T00:00:00Z" });
	const work = join(root, "work");
	fs.mkdirSync(work);
	link = join(work, ".rine");
	vi.stubEnv("HOME", home);
	vi.stubEnv("RINE_OWNER_DIR", join(root, "owner"));
	delete process.env.RINE_CONFIG_DIR;
	delete process.env.CLAUDE_PROJECT_DIR;
	vi.spyOn(process, "cwd").mockReturnValue(work);
	fs.symlinkSync(store, link, "dir");
	recordBoundDir(link);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

describe("readRineIdentity in a project with a bound .rine link", () => {
	it("reads its files from the store entry and keeps the link as found", () => {
		const creds = readRineIdentity(resolveRineConfig({}));

		expect(creds.dir).toMatchObject({ path: store, shown: link, source: "project" });
	});
});

describe("what a bound project shows", () => {
	it("detectRineSetup reports the link as the config dir", () => {
		expect(detectRineSetup({}).configDir).toBe(link);
	});

	async function until(predicate: () => boolean): Promise<void> {
		const deadline = Date.now() + 3_000;
		while (!predicate()) {
			if (Date.now() > deadline) throw new Error("timed out waiting for the service to log");
			await new Promise((r) => setTimeout(r, 10));
		}
	}

	it("the service names the link while it idles and when it starts", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("ECONNREFUSED");
			}),
		);
		const log: PluginLogger = logger();
		const api = {
			config: { channels: { rine: { baseUrl: "https://rine.test", pollIntervalMs: 20 } } },
			runtime: { channel: {} },
			logger: log,
		} as unknown as OpenClawPluginApi;
		const service = makeRineService(api);
		service.start({ logger: log } as never);
		try {
			await until(() => vi.mocked(log.warn).mock.calls.length > 0);
			expect(String(vi.mocked(log.warn).mock.calls[0]?.[0])).toContain(
				`no agent identity at ${link} `,
			);

			seedRuntime({ configDir: store });
			await until(() => vi.mocked(log.info).mock.calls.length > 0);
			expect(String(vi.mocked(log.info).mock.calls[0]?.[0])).toContain(
				`identity found at ${link} `,
			);
		} finally {
			service.stop?.({ logger: log } as never);
		}
	});
});
