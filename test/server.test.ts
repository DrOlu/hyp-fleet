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
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { FleetJobKind, FleetNodeKind } from "../contract.ts";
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
			if (command === "big") {
				options.onOutput?.(`${"x".repeat(30000)}TAIL`);
				return { exitCode: 0, output: "" };
			}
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

it("keeps the tail of a long command output and rejects an empty command", async () => {
	const { ann, node } = await participant();
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		const r = await ref.run!({ command: "big" }, ctx);
		assert.equal(r.output.length, 20000);
		assert.ok(r.output.endsWith("TAIL"));
		await assert.rejects(() => ref.run!({ command: "   " }, ctx), /fleet: the command is empty/);
	});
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

type JobRun = {
	results: Array<{ name: string; ok: boolean; exitCode: number; output: string; error?: string }>;
	nodeCount: number;
};
const byPlugin = { kind: "plugin", plugin: ids.plugin("hyp.fleet") } as const;

async function jobServer() {
	return await kindServer({ name: fleetPlugin.name, root: ROOT, server: nodeServer }, FleetJobKind, context);
}

async function nodeCard(k: KindServer<typeof FleetJobKind>, name: string, label: string) {
	return await k.things.make(
		{
			kind: FleetNodeKind.name,
			name,
			workspace: k.pi,
			input: { machine: "m-1", folder: "/srv", label },
			by: byPlugin,
		},
		context,
	);
}

it("a fleet job runs its command on every registered node and reports each result", async () => {
	const k2 = await jobServer();
	const ann = await k2.person("Ann");
	const nodeA = await nodeCard(k2, "node-a", "Node A");
	const nodeB = await nodeCard(k2, "node-b", "Node B");
	await k2.role(k2.pi, nodeA, { kind: "person", person: ann.person }, "participant");
	await k2.role(k2.pi, nodeB, { kind: "person", person: ann.person }, "participant");
	const job = await k2.thingIn(k2.pi, "job", { command: "uname", label: "All nodes" });
	let run: JobRun | undefined;
	await k2.holding(ann, k2.pi, job, async (ref, ctx) => {
		run = (await ref.run!({}, ctx)) as JobRun;
	});
	k2.close();
	assert.equal(run?.nodeCount, 2);
	assert.deepEqual((run?.results ?? []).map((r) => r.name).sort(), ["Node A", "Node B"]);
	assert.ok((run?.results ?? []).every((r) => r.ok && r.exitCode === 0 && r.output === "ran: uname\n"));
	const lines = readFileSync(auditFile, "utf8").trim().split("\n");
	const e = JSON.parse(lines[lines.length - 1] ?? "{}") as Entry;
	assert.equal(e.action, "fleet.run");
	assert.equal(e.subject, "All nodes");
	assert.match(e.detail, /all nodes \(2\) <- uname -> 2\/2 ok/);
});

it("a fleet job runs only on the nodes at its own place, not nodes in another workspace", async () => {
	const k2 = await jobServer();
	const ann = await k2.person("Ann");
	const here = await nodeCard(k2, "node-here", "Here");
	const other = await k2.workspace("01a2aaaa-0000-7000-8000-000000000002" as never);
	const there = await k2.things.make(
		{
			kind: FleetNodeKind.name,
			name: "node-there",
			workspace: other,
			input: { machine: "m-1", folder: "/srv", label: "There" },
			by: byPlugin,
		},
		context,
	);
	await k2.role(k2.pi, here, { kind: "person", person: ann.person }, "participant");
	await k2.role(other, there, { kind: "person", person: ann.person }, "participant");
	const job = await k2.thingIn(k2.pi, "job", { command: "uname", label: "Here only" });
	let run: JobRun | undefined;
	await k2.holding(ann, k2.pi, job, async (ref, ctx) => {
		run = (await ref.run!({}, ctx)) as JobRun;
	});
	k2.close();
	assert.equal(run?.nodeCount, 1);
	assert.deepEqual(
		(run?.results ?? []).map((r) => r.name),
		["Here"],
	);
});

it("a fleet job command override runs instead of the job command and reports a non-zero exit", async () => {
	const k2 = await jobServer();
	const ann = await k2.person("Ann");
	const nodeA = await nodeCard(k2, "node-a", "Node A");
	await k2.role(k2.pi, nodeA, { kind: "person", person: ann.person }, "participant");
	const job = await k2.thingIn(k2.pi, "job", { command: "uname", label: "All nodes" });
	let run: JobRun | undefined;
	await k2.holding(ann, k2.pi, job, async (ref, ctx) => {
		run = (await ref.run!({ command: "false" }, ctx)) as JobRun;
	});
	k2.close();
	assert.equal(run?.results[0]?.ok, false);
	assert.equal(run?.results[0]?.exitCode, 2);
});

it("a fleet job with no node cards runs on nothing and answers an empty run", async () => {
	const k2 = await jobServer();
	const ann = await k2.person("Ann");
	const job = await k2.thingIn(k2.pi, "job", { command: "uname", label: "Nobody" });
	let run: JobRun | undefined;
	await k2.holding(ann, k2.pi, job, async (ref, ctx) => {
		run = (await ref.run!({}, ctx)) as JobRun;
	});
	k2.close();
	assert.equal(run?.nodeCount, 0);
	assert.deepEqual(run?.results, []);
});

it("redacts common secrets from the audited command", async () => {
	const { ann, node } = await participant();
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		await ref.run!(
			{
				command:
					"curl -H 'Authorization: Bearer supersecret' 'https://user:pass@example.com/x?token=abc123' password=hunter2",
				cwd: "/tmp",
			},
			ctx,
		);
	});
	const text = readFileSync(auditFile, "utf8");
	assert.ok(!text.includes("supersecret"));
	assert.ok(!text.includes("user:pass"));
	assert.ok(!text.includes("abc123"));
	assert.ok(!text.includes("hunter2"));
	assert.match(text, /\[redacted\]/);
});

it("keeps the audit chain intact when two runs append at the same time", async () => {
	const { ann, node } = await participant();
	await k.holding(ann, k.pi, node, async (ref, ctx) => {
		await Promise.all([ref.run!({ command: "one" }, ctx), ref.run!({ command: "two" }, ctx)]);
	});
	const rows = readFileSync(auditFile, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Entry);
	assert.equal(rows.length, 2);
	assert.deepEqual(
		rows.map((r) => r.seq).sort((a, b) => a - b),
		[1, 2],
	);
	for (const e of rows) {
		assert.equal(
			e.hash,
			createHash("sha256")
				.update([e.prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n"))
				.digest("hex"),
		);
	}
});
