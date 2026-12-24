// The fleet node kind (`hyp.fleet.node`): one Pi Roam machine — a Radius machine or This device — that this Pi Roam
// can reach through the environments plugin's machine connections. Read: status (reachable, platform, home).
// Operate: run a shell command there. Every run appends a line to the shared audit trail.
import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	opt,
	participant,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { fleetPlugin } from "./plugin.ts";

/** The node's one view (`hyp.fleet.node`). */
export const FleetNodeView = fleetPlugin.view("node");

/** Whether the machine is reachable, and its platform and home folder. */
export const NodeStatus = obj({ ok: bool(), platform: str(), home: str() });

/** A command's result on the machine: its exit code, its output (capped) and how long it took. */
export const RunResult = obj({ exitCode: int(), output: str(), durationMs: int() });

/** A fleet node: a machine's thing id (Radius machine or This device), a default folder and a label. */
export const FleetNodeKind = fleetPlugin.thing("node", {
	version: 1,
	make: { atLeast: editor },
	state: { machine: str(), folder: str(), label: str() },
	input: obj({ machine: str({ min: 1, max: 200 }), folder: opt(str({ max: 500 })), label: opt(str({ max: 120 })) }),
	methods: {
		/** Whether the machine can be reached now: { ok, platform, home }. */
		status: method(obj({}), NodeStatus),
		/** Runs a shell command on the machine (in `cwd`: the node's folder or given): { exitCode, output, durationMs }. */
		run: method(
			obj({
				command: str({ min: 1, max: 8000 }),
				cwd: opt(str({ max: 500 })),
				timeoutMs: opt(int({ min: 1000, max: 600000 })),
			}),
			RunResult,
		),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["machine", "folder", "label", "status"],
			atLeast: viewer,
		},
		operate: {
			label: messages.message("tickOperate"),
			gives: ["read", "run"],
			atLeast: participant,
		},
	},
});

/** One node's result in a fleet job run. */
export const JobNodeResult = obj({
	node: str(),
	name: str(),
	ok: bool(),
	exitCode: int(),
	output: str(),
	durationMs: int(),
	error: opt(str()),
});

/** A fleet job run: every node's result. */
export const JobRun = obj({ results: arr(JobNodeResult), nodeCount: int() });

/** A fleet job: one command to run on every fleet node at its place. The job's own label names it. */
export const FleetJobView = fleetPlugin.view("job");

export const FleetJobKind = fleetPlugin.thing("job", {
	version: 1,
	make: { atLeast: editor },
	state: { command: str(), label: str(), home: str() },
	input: obj({ command: str({ min: 1, max: 8000 }), label: opt(str({ max: 120 })) }),
	methods: {
		/** Runs the job's command (or the given one) on every fleet node card; answers every node's result. */
		run: method(
			obj({ command: opt(str({ min: 1, max: 8000 })), timeoutMs: opt(int({ min: 1000, max: 600000 })) }),
			JobRun,
		),
	},
	ticks: {
		read: {
			label: messages.message("jobTickRead"),
			gives: ["command", "label"],
			atLeast: viewer,
		},
		operate: {
			label: messages.message("jobTickOperate"),
			gives: ["read", "run"],
			atLeast: participant,
		},
	},
});

/** A fleet node's id. */
export type FleetNodeId = IdOf<typeof FleetNodeKind>;
/** A fleet node's id's schema (see `FleetNodeId`). */
export const FleetNodeId = str<FleetNodeId>();
