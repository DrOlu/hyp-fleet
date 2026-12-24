// The fleet node on the page: label, machine id and folder, whether the machine is reachable now (platform, home),
// and a command box to run a shell command on it; Read alone hides the command box.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	BoltIcon,
	ComputerIcon,
	ErrorLine,
	InputRow,
	type MakeProps,
	RowList,
	type ThingViewProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { FleetJobKind, FleetJobView, FleetNodeKind, FleetNodeView } from "./contract.ts";
import { messages } from "./messages.ts";

type StatusT = { ok: boolean; platform: string; home: string };
type RunT = { exitCode: number; output: string; durationMs: number };
type JobResultT = {
	node: string;
	name: string;
	ok: boolean;
	exitCode: number;
	output: string;
	durationMs: number;
	error?: string;
};
type JobRunT = { results: JobResultT[]; nodeCount: number };

export default defineFacet((_host, self) => {
	thingPage(self, FleetNodeKind, {
		title: messages.message("kindTitle"),
		icon: ComputerIcon,
		make: { component: NodeMake },
		views: [
			{
				id: FleetNodeView,
				title: messages.message("view"),
				area: "main",
				component: NodeScreen,
				read: ["machine", "folder", "label"],
			},
		],
	});
	thingPage(self, FleetJobKind, {
		title: messages.message("jobKindTitle"),
		icon: BoltIcon,
		make: { component: JobMake },
		views: [
			{
				id: FleetJobView,
				title: messages.message("jobView"),
				area: "main",
				component: JobScreen,
				read: ["command", "label"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

/** The make step: the machine thing id, a default folder and a label. */
function NodeMake({ onState, prefill }: MakeProps<{ machine: string; folder?: string; label?: string }>) {
	const { t } = useMessages(messages);
	const [machine, setMachine] = useState(prefill?.machine ?? "");
	const [folder, setFolder] = useState(prefill?.folder ?? "");
	const [label, setLabel] = useState(prefill?.label ?? "");
	const m = machine.trim();
	const f = folder.trim().slice(0, 500);
	const l = label.trim().slice(0, 120);
	useMakeState(
		onState,
		() =>
			m === ""
				? { kind: "missing", line: t("makeMissingMachine") }
				: { kind: "ready", input: { machine: m, folder: f, label: l } },
		[m, f, l, t],
	);
	return (
		<RowList>
			<InputRow
				data={{ "data-fleet-machine": "" }}
				label={t("makeMachine")}
				onChange={setMachine}
				placeholder={t("makeMachinePlaceholder")}
				value={machine}
			/>
			<InputRow
				data={{ "data-fleet-folder": "" }}
				label={t("makeFolder")}
				onChange={setFolder}
				placeholder={t("makeFolderPlaceholder")}
				value={folder}
			/>
			<InputRow
				data={{ "data-fleet-label": "" }}
				label={t("makeLabel")}
				onChange={setLabel}
				placeholder={t("makeLabelPlaceholder")}
				value={label}
			/>
		</RowList>
	);
}

/** A fleet node: reachability, the machine details and a command box. */
function NodeScreen({ held }: ThingViewProps<typeof FleetNodeKind, ["machine", "folder", "label"]>) {
	const { machine, folder, label } = held.data;
	const read = held.can.read;
	const operate = held.can.operate;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [status, setStatus] = useState<StatusT | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const [checkedAt, setCheckedAt] = useState<string | null>(null);
	const [command, setCommand] = useState("");
	const [result, setResult] = useState<RunT | null>(null);
	const [runError, setRunError] = useState<string | null>(null);

	const loadStatus = async () => {
		if (read === undefined) return;
		setChecking(true);
		const s = await action.overlap((ctx) => read.status({}, ctx));
		setChecking(false);
		setCheckedAt(new Date().toLocaleTimeString());
		if (s.kind === "done") {
			setStatus(s.value as StatusT);
			setStatusError(null);
		} else if (s.kind === "failed") {
			setStatus(null);
			setStatusError(s.error);
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: check once, when the read tick is there
	useEffect(() => {
		void loadStatus();
	}, []);

	const onRun = async () => {
		const c = command.trim();
		if (c === "" || operate === undefined) return;
		setResult(null);
		setRunError(null);
		const r = await action.run((ctx) => operate.run({ command: c }, ctx));
		if (r.kind === "done") setResult(r.value as RunT);
		else if (r.kind === "failed") setRunError(r.error);
	};

	return (
		<Stack gap="small">
			<Text data-node-label>{label || t("unnamed")}</Text>
			<Text data-node-machine>{machine}</Text>
			{folder !== "" && <Text data-node-folder>{folder}</Text>}
			{checking ? (
				<Text data-node-status>{t("statusChecking")}</Text>
			) : status !== null ? (
				<Text data-node-status>{`${t("statusReachable")} · ${status.platform} · ${status.home}`}</Text>
			) : statusError !== null ? (
				<Text data-node-status>{`${t("statusUnreachable")}: ${statusError}`}</Text>
			) : (
				<Text data-node-status>{t("statusChecking")}</Text>
			)}
			{checkedAt !== null && !checking && <Text data-node-checked>{`${t("checkedAt")} ${checkedAt}`}</Text>}
			<Button data-check pending={checking} onClick={() => void loadStatus()}>
				{t("check")}
			</Button>
			{operate === undefined ? (
				<Text data-run-unavailable>{t("noOperate")}</Text>
			) : (
				<Stack gap="small">
					<input
						data-run-command
						placeholder={t("runPlaceholder")}
						value={command}
						onChange={(e) => setCommand(e.currentTarget.value)}
					/>
					<Button
						data-run-submit
						pending={action.pending}
						disabled={command.trim() === ""}
						onClick={() => void onRun()}
					>
						{t("runButton")}
					</Button>
				</Stack>
			)}
			{runError !== null && <Text data-run-error>{runError}</Text>}
			{result !== null && (
				<Stack gap="small">
					<Text data-run-exit>{`${t("exitCode")}: ${result.exitCode}`}</Text>
					<Text data-run-output-label>{t("output")}</Text>
					<pre data-run-output>{result.output}</pre>
				</Stack>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

/** The make step of a fleet job: its command and a label. */
function JobMake({ onState, prefill }: MakeProps<{ command: string; label?: string }>) {
	const { t } = useMessages(messages);
	const [command, setCommand] = useState(prefill?.command ?? "");
	const [label, setLabel] = useState(prefill?.label ?? "");
	const c = command.trim();
	const l = label.trim().slice(0, 120);
	useMakeState(
		onState,
		() =>
			c === ""
				? { kind: "missing", line: t("makeMissingCommand") }
				: { kind: "ready", input: { command: c, label: l } },
		[c, l, t],
	);
	return (
		<RowList>
			<InputRow
				data={{ "data-job-command": "" }}
				label={t("makeCommand")}
				onChange={setCommand}
				placeholder={t("makeCommandPlaceholder")}
				value={command}
			/>
			<InputRow
				data={{ "data-job-label": "" }}
				label={t("makeLabel")}
				onChange={setLabel}
				placeholder={t("makeLabelPlaceholder")}
				value={label}
			/>
		</RowList>
	);
}

/** A fleet job: its command, a Run on all nodes button and every node's result. */
function JobScreen({ held }: ThingViewProps<typeof FleetJobKind, ["command", "label"]>) {
	const { command, label } = held.data;
	const operate = held.can.operate;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [run, setRun] = useState<JobRunT | null>(null);
	const [runError, setRunError] = useState<string | null>(null);

	const onRun = async () => {
		if (operate === undefined) return;
		setRun(null);
		setRunError(null);
		const r = await action.run((ctx) => operate.run({}, ctx));
		if (r.kind === "done") setRun(r.value as JobRunT);
		else if (r.kind === "failed") setRunError(r.error);
	};

	return (
		<Stack gap="small">
			<Text data-job-label>{label || t("jobUnnamed")}</Text>
			<Text data-job-command>{command}</Text>
			{operate === undefined ? (
				<Text data-job-unavailable>{t("jobNoOperate")}</Text>
			) : (
				<Button data-job-run pending={action.pending} onClick={() => void onRun()}>
					{t("runAll")}
				</Button>
			)}
			{runError !== null && <Text data-job-error>{runError}</Text>}
			{run !== null &&
				(run.nodeCount === 0 ? (
					<Text data-job-nodes>{t("noNodes")}</Text>
				) : (
					<Stack gap="small">
						<Text data-job-count>{`${run.nodeCount} ${t("nodeCount")}`}</Text>
						{run.results.map((r, i) => (
							<Stack key={r.node ?? i} gap="small">
								<Text data-job-result={r.name}>
									{`${r.name} — ${r.ok ? `exit ${r.exitCode}` : r.error ? `${t("nodeFailed")}: ${r.error}` : `exit ${r.exitCode}`}`}
								</Text>
								{r.output !== "" && <pre data-job-output={r.name}>{r.output}</pre>}
							</Stack>
						))}
					</Stack>
				))}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
