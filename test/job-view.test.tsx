// The fleet job view on page stand-ins (/v1/testing/page): label, command, Run on all nodes button and every node's
// result; Read alone hides the button.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { FleetJobKind, FleetJobView } from "../contract.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const job = ids.thing("j1", FleetJobKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
beforeEach(async () => {
	const command = standInValue<string>("uname -a");
	const label = standInValue<string>("All nodes");
	const home = standInValue<string>(pi);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: job, kind: FleetJobKind.name, name: "All nodes", ticks: ["read", "operate"] }],
			},
			serve: [
				standIn(FleetJobKind, ({ self }) => ({
					command: () => command.watch(self),
					label: () => label.watch(self),
					home: home.watch(self),
					run: async () => ({
						nodeCount: 2,
						results: [
							{ node: "n1", name: "Node A", ok: true, exitCode: 0, output: "darwin\n", durationMs: 5 },
							{ node: "n2", name: "Node B", ok: false, exitCode: 2, output: "", durationMs: 7, error: "boom" },
						],
					}),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "hyp.fleet", facet: web }],
			address: `/w/${pi}/t/${job}?view=${FleetJobView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("shows the job label and command, runs on all nodes and lists each result", async () => {
	await page.screen.findByText("All nodes");
	await page.screen.findByText("uname -a");
	await page.user.click(await page.screen.findByRole("button", { name: "Run on all nodes" }));
	await page.screen.findByText("2 nodes");
	await page.screen.findByText("Node A — exit 0");
	await page.screen.findByText("Node B — failed: boom");
	await page.screen.findByText("darwin");
	assert.deepEqual(page.errors, []);
});

it("with Read alone, shows the command but no run button", async () => {
	page.behavior.setTicks(job, ["read"]);
	await page.screen.findByText("You can see this job but not run it.");
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Run on all nodes" }) === null));
	assert.deepEqual(page.errors, []);
});
