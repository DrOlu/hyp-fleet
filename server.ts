// The fleet node kind on the server: reach a machine through the environments plugin's machine connections (a Radius
// machine or This device), answer its platform and home folder, and run a shell command there.
// Every run appends one line to the shared audit trail (the record.py / hyp.audit-trail hash-chained events.jsonl;
// OLU_AUDIT_EVENTS overrides the path; best-effort, never fails the run).
import { createHash } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { arr, callerKeyOf, defineFacet, method, obj, plugin, str } from "@earendil-works/pi-roam/v1";
import { Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { FleetJobKind, FleetNodeKind } from "./contract.ts";
import { fleetPlugin } from "./plugin.ts";

/** A machine's thing id (a Radius machine or This device). */
const Machine = fleetPlugin.thingValue(FleetNodeKind, "machine", { version: 1, schema: str(), empty: "" });
/** Its default working folder. */
const Folder = fleetPlugin.thingValue(FleetNodeKind, "folder", { version: 1, schema: str(), empty: "" });
/** Its display label. */
const Label = fleetPlugin.thingValue(FleetNodeKind, "label", { version: 1, schema: str(), empty: "" });
/** A fleet job's command and label. */
const JobCommand = fleetPlugin.thingValue(FleetJobKind, "job-command", { version: 1, schema: str(), empty: "" });
const JobLabel = fleetPlugin.thingValue(FleetJobKind, "job-label", { version: 1, schema: str(), empty: "" });
const JobHome = fleetPlugin.thingValue(FleetJobKind, "job-home", { version: 1, schema: str(), empty: "" });

type Json = Record<string, unknown>;

export type MachineRunOptions = { cwd?: string; timeout?: number; onOutput?: (text: string) => void };

/** What the server needs of a reached machine: its platform, home folder and a command runner. */
export type MachineLike = {
	platform: string;
	home: string;
	exec(command: string, options: MachineRunOptions, ctx: unknown): Promise<{ exitCode: number; output: string }>;
};

type Reach = (machine: string, ctx: unknown) => Promise<MachineLike | undefined>;

type HostLike = {
	platform: string;
	home: string;
	env: {
		exec(
			command: string,
			options: { cwd?: unknown; timeout?: number; onOutput?: (text: string) => void },
			context: unknown,
		): Promise<{ ok: true; value: { exitCode: number } } | { ok: false; error: { message?: string } }>;
	};
};
type KeepLike = {
	reach(machine: unknown, kind: unknown, context: unknown): Promise<HostLike | undefined>;
	status(machine: unknown): string;
};

/** The environments machine interface's name, and its machine connections registry (shared by name and version). */
const MACHINE_INTERFACE = "pi.environments.machine";
const environments = plugin("pi.environments");
const MachineConnections = environments.registry<KeepLike, KeepLike>("connections", { version: 1 });

/** The fleet's node registry: every node thing (its id and workspace), kept in a persisted document. */
const FleetNodesDoc = fleetPlugin.document("nodes", {
	schema: obj({ nodes: arr(obj({ thing: str(), workspace: str() })) }),
	version: 1,
	initial: () => ({ nodes: [] }),
	persist: true,
	checkpointWhen: () => true,
});
const FleetRegistry = fleetPlugin.local("registry", {
	version: 1,
	params: {},
	members: {
		nodes: method(obj({}), arr(obj({ thing: str(), workspace: str() }))),
		add: method(obj({ thing: str(), workspace: str() })),
		remove: method(obj({ thing: str() })),
	},
});

let reachOverride: Reach | undefined;

/** Tests: replace the environments machine reach with a fake host (undefined restores the real one). */
export function setReachForTests(reach: Reach | undefined): void {
	reachOverride = reach;
}

// ------------------------------------------------------------------ the shared audit trail (hash-chained JSONL)

const GENESIS = "0".repeat(64);

function auditPath(): string {
	return process.env.OLU_AUDIT_EVENTS ?? join(homedir(), ".config", "pi", "hyp-audit", "events.jsonl");
}

/** sha256 over prev + the entry's fields — the `record.py` / `hyp.audit-trail` formula. */
function hashOf(
	prev: string,
	e: { seq: number; at: number; actor: string; action: string; subject: string; detail: string },
): string {
	const body = [prev, e.seq, e.at, e.actor, e.action, e.subject, e.detail].join("\n");
	return createHash("sha256").update(body).digest("hex");
}

/** One-line audit text: control characters become spaces, runs collapse, and the text is capped. */
function auditText(value: string, max = 400): string {
	let out = "";
	for (const ch of String(value ?? "")) {
		const code = ch.charCodeAt(0);
		out += code < 32 || code === 127 ? " " : ch;
	}
	return out.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Hide common credential shapes before a command reaches the audit file. */
function redact(text: string): string {
	return String(text ?? "")
		.replace(/\/\/([^/\s:@]+):([^/\s@]+)@/g, "//[redacted]@")
		.replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, "$1[redacted]")
		.replace(
			/((?:password|passwd|pwd|token|secret|api[_-]?key|authorization)\s*[=:]\s*)(?:bearer\s+)?[^\s"']+/gi,
			"$1[redacted]",
		);
}

/** Serialize audit appends across calls/processes with a lock file; stale locks older than 10s are cleared. */
function withAuditLock<T>(path: string, fn: () => T): T | undefined {
	const lock = `${path}.lock`;
	let fd: number | undefined;
	const deadline = Date.now() + 2000;
	while (fd === undefined && Date.now() < deadline) {
		try {
			fd = openSync(lock, "wx");
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10000) unlinkSync(lock);
			} catch {
				// another writer may have released it
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}
	if (fd === undefined) return undefined;
	try {
		return fn();
	} finally {
		try {
			closeSync(fd);
		} catch {
			// ignore
		}
		try {
			unlinkSync(lock);
		} catch {
			// ignore
		}
	}
}

/** Appends one chained entry; best-effort (an audit write never fails the run). */
function appendAudit(action: string, subject: string, detail: string, actor: string): void {
	try {
		const path = auditPath();
		mkdirSync(dirname(path), { recursive: true });
		withAuditLock(path, () => {
			let prev = GENESIS;
			let seq = 0;
			if (existsSync(path)) {
				const lines = readFileSync(path, "utf8")
					.split("\n")
					.filter((l) => l.trim() !== "");
				const last = lines[lines.length - 1];
				if (last !== undefined) {
					try {
						const j = JSON.parse(last) as Json;
						seq = Number(j.seq ?? 0);
						prev = String(j.hash ?? GENESIS);
					} catch {
						// unreadable last line: continue the numbering it would have had
					}
				}
			}
			const e = {
				seq: seq + 1,
				at: Date.now(),
				actor: auditText(actor, 120),
				action: auditText(action, 200),
				subject: auditText(subject, 200),
				detail: auditText(detail, 400),
			};
			appendFileSync(path, `${JSON.stringify({ ...e, prev, hash: hashOf(prev, e) })}\n`);
		});
	} catch {
		// the audit is best-effort: a run must not fail because of it
	}
}

export default defineFacet((host) => {
	host.serve(FleetRegistry, (_params, self) => {
		const doc = self.document(FleetNodesDoc);
		return {
			nodes: async (_args, _ctx) => doc.value.nodes as Array<{ thing: string; workspace: string }>,
			add: async ({ thing, workspace }, ctx) => {
				await doc.change((draft) => {
					const list = draft.nodes as Array<{ thing: string; workspace: string }>;
					if (!list.some((n) => n.thing === thing)) list.push({ thing, workspace });
				}, ctx);
				return null;
			},
			remove: async ({ thing }, ctx) => {
				await doc.change((draft) => {
					draft.nodes = (draft.nodes as Array<{ thing: string; workspace: string }>).filter(
						(n) => n.thing !== thing,
					);
				}, ctx);
				return null;
			},
		};
	});
	thingServer(host, FleetNodeKind, {
		values: [Machine, Folder, Label],
		implement: ({ thing, self, caller }) => {
			const machine = Machine.at(self, thing);
			const folder = Folder.at(self, thing);
			const label = Label.at(self, thing);
			const things = self.get(Things, {});
			const machineKeep = reachOverride === undefined ? self.registry(MachineConnections) : undefined;
			const machineId = () => String(machine.value.value);
			const folderPath = () => String(folder.value.value);
			const subject = () => String(label.value.value || machineId());
			const actor = () => {
				const p = caller as unknown as { name?: unknown; kind?: unknown };
				return (typeof p.name === "string" && p.name !== "" ? p.name : String(p.kind ?? "unknown")) || "unknown";
			};
			const realReach = async (id: string, ctx: unknown): Promise<MachineLike | undefined> => {
				const keep = machineKeep?.value;
				if (keep === undefined) return undefined;
				const workspace = await things.pi({}, ctx as never);
				const answer = await things.answerOf(
					{ workspace, thing: id as never, callerKey: callerKeyOf({ kind: "server" } as never) },
					ctx as never,
				);
				if (answer === null) return undefined;
				if (answer.kind !== MACHINE_INTERFACE && answer.implements !== MACHINE_INTERFACE) return undefined;
				const host = await keep.reach(id, answer.kind, ctx);
				if (host === undefined) return undefined;
				return {
					platform: host.platform,
					home: String(host.home),
					exec: async (command, options, c) => {
						let out = "";
						const res = await host.env.exec(
							command,
							{
								cwd: options.cwd as never,
								timeout: options.timeout,
								onOutput: (text: string) => {
									out += text;
									options.onOutput?.(text);
								},
							},
							c as never,
						);
						if (!res.ok) throw new Error(res.error.message ?? "fleet: command failed");
						return { exitCode: res.value.exitCode, output: out };
					},
				};
			};
			const reach = (id: string, ctx: unknown) => (reachOverride ?? realReach)(id, ctx);
			return {
				machine: () => machine.value,
				folder: () => folder.value,
				label: () => label.value,
				status: async (_args, ctx) => {
					const id = machineId();
					const at = await reach(id, ctx);
					if (at === undefined) throw new Error(`fleet: machine ${id} can't be reached`);
					return { ok: true, platform: at.platform, home: at.home };
				},
				run: async ({ command, cwd, timeoutMs }, ctx) => {
					const id = machineId();
					if (command.trim() === "") throw new Error("fleet: the command is empty");
					const at = (cwd ?? "").trim() !== "" ? (cwd as string) : folderPath();
					const started = Date.now();
					let output = "";
					const oneLine = redact(auditText(command, 160));
					try {
						const host = await reach(id, ctx);
						if (host === undefined) throw new Error(`fleet: machine ${id} can't be reached`);
						const res = await host.exec(
							command,
							{
								cwd: at === "" ? undefined : at,
								timeout: Math.max(1000, Math.min(600000, timeoutMs ?? 60000)),
								onOutput: (text) => {
									output += text;
									if (output.length > 60000) output = output.slice(-60000);
								},
							},
							ctx,
						);
						const durationMs = Date.now() - started;
						appendAudit("fleet.run", subject(), `${oneLine} -> exit ${res.exitCode}`, actor());
						// Keep the tail: the end of a long output holds the exit lines and the error, not its head.
						return { exitCode: res.exitCode, output: output.slice(-20000), durationMs };
					} catch (e) {
						const why = e instanceof Error ? e.message : String(e);
						appendAudit("fleet.run", subject(), `${oneLine} -> failed: ${redact(auditText(why, 160))}`, actor());
						throw e;
					}
				},
			};
		},
		/** A new node's machine, folder and label, before the commit that makes it; a throw makes nothing. */
		making: async ({ thing, input }, ctx) => {
			await Machine.start(thing, input.machine, ctx);
			await Folder.start(thing, input.folder ?? "", ctx);
			await Label.start(thing, input.label ?? "", ctx);
		},
		/** Registers the new node in the fleet registry, so fleet jobs run on it. */
		made: async ({ thing, workspace }, ctx) => {
			await (await ctx.get(FleetRegistry, {})).add({ thing, workspace }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(FleetRegistry, {})).remove({ thing }, ctx);
		},
	});
	thingServer(host, FleetJobKind, {
		values: [JobCommand, JobLabel, JobHome],
		implement: ({ thing, self, caller }) => {
			const command = JobCommand.at(self, thing);
			const jobLabel = JobLabel.at(self, thing);
			const jobHome = JobHome.at(self, thing);
			const actor = () => {
				const p = caller as unknown as { name?: unknown; kind?: unknown };
				return (typeof p.name === "string" && p.name !== "" ? p.name : String(p.kind ?? "unknown")) || "unknown";
			};
			const subject = () => String(jobLabel.value.value || "fleet job");
			return {
				command: () => command.value,
				label: () => jobLabel.value,
				home: jobHome.value,
				run: async ({ command: override, timeoutMs }, ctx) => {
					const cmd = (override ?? String(command.value.value)).trim();
					if (cmd === "") throw new Error("fleet: the job has no command");
					const reg = await ctx.get(FleetRegistry, {});
					const ownWorkspace = String(jobHome.value.value);
					const allNodes = await reg.nodes({}, ctx);
					// A job runs on the fleet nodes at its own place; a legacy job with no place runs on all.
					const nodes = ownWorkspace === "" ? allNodes : allNodes.filter((n) => n.workspace === ownWorkspace);
					const results: Array<{
						node: string;
						name: string;
						ok: boolean;
						exitCode: number;
						output: string;
						durationMs: number;
						error?: string;
					}> = [];
					for (const n of nodes) {
						const started = Date.now();
						let name = n.thing;
						try {
							const ref = await ctx.get(FleetNodeKind.contract, {
								workspace: n.workspace,
								thing: n.thing,
							} as never);
							const nm = (ref as unknown as { label?: { value?: unknown } }).label?.value;
							if (typeof nm === "string" && nm !== "") name = nm;
							const runMethod = ref.run;
							if (runMethod === undefined) throw new Error("fleet: run is not granted on this node");
							const r = await runMethod({ command: cmd, timeoutMs }, ctx);
							results.push({
								node: n.thing,
								name,
								ok: r.exitCode === 0,
								exitCode: r.exitCode,
								output: r.output,
								durationMs: r.durationMs,
							});
						} catch (e) {
							const why = e instanceof Error ? e.message : String(e);
							results.push({
								node: n.thing,
								name,
								ok: false,
								exitCode: -1,
								output: "",
								durationMs: Date.now() - started,
								error: why.slice(0, 300),
							});
						}
					}
					const okCount = results.filter((r) => r.ok).length;
					appendAudit(
						"fleet.run",
						subject(),
						`all nodes (${results.length}) <- ${redact(auditText(cmd, 160))} -> ${okCount}/${results.length} ok`,
						actor(),
					);
					return { results, nodeCount: results.length };
				},
			};
		},
		making: async ({ thing, workspace, input }, ctx) => {
			await JobCommand.start(thing, input.command, ctx);
			await JobLabel.start(thing, input.label ?? "", ctx);
			await JobHome.start(thing, workspace, ctx);
		},
	});
});
