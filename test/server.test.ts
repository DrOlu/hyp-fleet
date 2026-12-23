// The fleet node kind on the server: status / run go through the environments machine reach (a fake host here); every
// run appends a hash-chained audit line; a Viewer reads but cannot run; an unreachable machine is an error.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { FleetNodeKind } from "../contract.ts";
import { fleetPlugin } from "../plugin.ts";
import nodeServer, { type MachineLike, setReachForTests } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MACHINE = "m-1";
let k: KindServer<typeof FleetNodeKind>;
let auditFile = "";
let calls: Array<{ command: string; cwd?: string; timeout?: number }> = [];

const fakeHost = (machine: string): MachineLike | undefined => {
	if (machine === "missing") return undefined;
	return {
		platform: "posix",
		home: "/home/test",
		exec: async (command, options) => {
			calls.push({ command, cwd: options.cwd, timeout: options.timeout });
			const out = `ran: ${command}\n`;
			options.onOutput?.(out);
			return { exitCode: command === "false" ? 2 : 0, output: out };
		},
	};
};

beforeEach(async () => {
	auditFile = join(mkdtempSync(join(tmpdir(), "fleet-audit-")), "events.jsonl");
	process.env.OLU_AUDIT_EVENTS = auditFile;
	calls = [];
	setReachForTests(async (machine: string) => fakeHost(machine));
	k = await kindServer({ name: fleetPlugin.name, root: ROOT, server: nodeServer }, FleetNodeKind, context);
});
afterEach(() => {
	delete process.env.OLU_AUDIT_EVENTS;
	setReachForTests(undefined);
	k.close();
});

type Entry = {
	seq: number;
	at: number;
	actor: string;
	action: string;
	subject: string;
	detail: string;
	prev: string;
	hash: string;
};

async function participant(url = "m-1") {
	const ann = await k.person("Ann");
	const node = await k.thingIn(k.pi, "node", { machine: url, folder: "/srv", label: "AIOP box" });
	await k.role(k.pi, node, { kind: "person", person: ann.person }, "participant");
	return { ann, node };
}

it("status answers the machine platform and home; an unknown machine is an error", async () => {
	const { ann, node } = await participant();
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		const s = await ref.status!({}, ctx);
		assert.deepEqual(s, { ok: true, platform: "posix", home: "/home/test" });
	});
	const { ann: bob, node: dead } = await participant("missing");
	await k.holding(bob, k.pi, dead, async (ref, ctx) => {
		await assert.rejects(() => ref.status!({}, ctx), /fleet: machine missing can.t be reached/);
	});
});

it("runs a command in the node folder, returns its output and appends an audit line", async () => {
	const { ann, node } = await participant();
	let res: { exitCode: number; output: string; durationMs: number } | undefined;
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		res = await ref.run!({ command: "uname -a", timeoutMs: 5000 }, ctx);
	});
	assert.equal(res?.exitCode, 0);
	assert.equal(res?.output, "ran: uname -a\n");
	assert.ok((res?.durationMs ?? -1) >= 0);
	assert.deepEqual(calls[0], { command: "uname -a", cwd: "/srv", timeout: 5000 });
	const lines = readFileSync(auditFile, "utf8").trim().split("\n");
	assert.equal(lines.length, 1);
	const e = JSON.parse(lines[0] ?? "{}") as Entry;
	assert.equal(e.seq, 1);
	assert.equal(e.prev, "0".repeat(64));
	assert.equal(e.action, "fleet.run");
	assert.equal(e.subject, "AIOP box");
	assert.match(e.detail, /uname -a -> exit 0/);
	assert.equal(
		e.hash,
		createHash("sha256")
			.update([e.prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n"))
			.digest("hex"),
	);
});

it("cwd overrides the node folder and a non-zero exit code is a result, audited", async () => {
	const { ann, node } = await participant();
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		const r = await ref.run!({ command: "false", cwd: "/tmp", timeoutMs: 1000 }, ctx);
		assert.equal(r.exitCode, 2);
	});
	assert.equal(calls[0]?.cwd, "/tmp");
	const e = JSON.parse(readFileSync(auditFile, "utf8").trim()) as Entry;
	assert.match(e.detail, /false -> exit 2/);
});

it("an unreachable machine fails the run and audits the failure", async () => {
	const { ann, node } = await participant("missing");
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		await assert.rejects(() => ref.run!({ command: "ls" }, ctx), /fleet: machine missing can.t be reached/);
	});
	const e = JSON.parse(readFileSync(auditFile, "utf8").trim()) as Entry;
	assert.match(e.detail, /ls -> failed: fleet: machine missing can.t be reached/);
});

it("lets a Viewer read status but not run", async () => {
	const ann = await k.person("Ann");
	const node = await k.thingIn(k.pi, "node", { machine: MACHINE, folder: "", label: "Box" });
	await k.role(k.pi, node, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		assert.equal(ref.run, undefined);
		const s = await ref.status!({}, ctx);
		assert.equal(s.ok, true);
	});
});
