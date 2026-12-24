// The fleet node view on page stand-ins (/v1/testing/page): label, machine id, folder, reachable status, the command
// box running a command and showing the exit code and output; Read alone hides the command box.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { FleetNodeKind, FleetNodeView } from "../contract.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const node = ids.thing("n1", FleetNodeKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
beforeEach(async () => {
	const machine = standInValue<string>("m-1");
	const folder = standInValue<string>("/srv");
	const label = standInValue<string>("AIOP box");
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: node, kind: FleetNodeKind.name, name: "AIOP box", ticks: ["read", "operate"] }],
			},
			serve: [
				standIn(FleetNodeKind, ({ self }) => ({
					machine: () => machine.watch(self),
					folder: () => folder.watch(self),
					label: () => label.watch(self),
					status: async () => ({ ok: true, platform: "posix", home: "/home/test" }),
					run: async ({ command }: { command: string }) => ({
						exitCode: 0,
						output: `ran: ${command}\n`,
						durationMs: 5,
					}),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "hyp.fleet", facet: web }],
			address: `/w/${pi}/t/${node}?view=${FleetNodeView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("shows the label, machine id, folder and reachable status", async () => {
	await page.screen.findByText("AIOP box");
	await page.screen.findByText("m-1");
	await page.screen.findByText("/srv");
	await page.screen.findByText("reachable · posix · /home/test");
	assert.deepEqual(page.errors, []);
});

it("Check refreshes the status and shows the checked time", async () => {
	await page.user.click(await page.screen.findByRole("button", { name: "Check" }));
	await page.screen.findByText(/checked at/);
	await page.screen.findByText("reachable · posix · /home/test");
	assert.deepEqual(page.errors, []);
});

it("runs a command and shows the exit code and output", async () => {
	const input = await page.screen.findByPlaceholderText("command to run on this machine");
	await page.user.type(input, "uname -a");
	await page.user.click(await page.screen.findByRole("button", { name: "Run" }));
	await page.screen.findByText("Exit code: 0");
	await page.screen.findByText("ran: uname -a");
	assert.deepEqual(page.errors, []);
});

it("with Read alone, shows status but no command box", async () => {
	page.behavior.setTicks(node, ["read"]);
	await page.screen.findByText("You can see this node but not run commands on it.");
	await waitFor(() => assert.ok(page.screen.queryByPlaceholderText("command to run on this machine") === null));
	await page.screen.findByText("reachable · posix · /home/test");
	assert.deepEqual(page.errors, []);
});
