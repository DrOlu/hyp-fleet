# Changelog

## [0.2.5] - 2026-12-25

- **Security/audit fixes**: audit appends are serialized with a lock file so concurrent runs keep the chain intact;
  audit text is one-line and capped; common secrets in commands (bearer tokens, URL credentials, token/password
  parameters) are redacted before auditing; run timeouts are clamped to 1s–10m.
- Tests: concurrent runs keep the chain valid, command secrets are redacted.

## [0.2.4] - 2026-12-24

- Version metadata: `plugin.json` and `package.json` now both read 0.2.4 (0.2.3 left `plugin.json` at 0.2.2). No behavior change beyond workspace-scoped jobs in 0.2.3.

## [0.2.3] - 2026-12-24

- **Jobs are scoped to their own place**: a fleet job now remembers the workspace it was made in and `run` only runs its
  registered node cards that live in that same workspace. So a WemaBank job runs the WEMA nodes and never tries a card
  in Hyperspace (which a WemaBank-only Admin could not reach). Legacy jobs with no remembered place keep running on all
  nodes.
- Test: a job skips a node card that lives in another workspace.

## [0.2.2] - 2026-12-24

- **Check feedback**: the Node view shows "Checking the machine…" and a pending Check button while a check runs, and a
  "checked at HH:MM:SS" line afterwards — previously a re-check of an already-reachable node looked like nothing
  happened.
- Page test: Check refreshes the status and shows the checked time.

## [0.2.1] - 2026-12-23

- **Audit fixes**: a node `run` keeps the **tail** (last 20 000 characters) of a long output instead of its head, and
  rejects a whitespace-only command before touching the machine.
- Tests: tail truncation, empty command rejection.

## [0.2.0] - 2026-12-23

- **Fleet job** (`hyp.fleet.job`): one command run on every fleet node card — the job's server method lists the
  registered nodes (the plugin's persisted node registry, kept by the node kind's `made`/`deleted` hooks), calls each
  node's `run`, returns every node's result (exit code, output, error) and appends a `fleet.run` audit line.
- **Job view**: label and command, a **Run on all nodes** button, a per-node result list with outputs; Read alone
  hides the button.
- Registry, server and page tests for jobs.

## [0.1.0] - 2026-12-23

- First version: `hyp.fleet.node` kind (state machine/folder/label, make form), server methods `status` and `run`
  over the environments plugin's machine connections (`MachineConnections` / `reachMachine`), ticks read/operate,
  `fleet.run` audit line per run, the Node view (reachability, command box, exit code and output) and tests.
