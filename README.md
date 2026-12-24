# Fleet node

A Pi Roam plugin: one card per Pi Roam machine (a Radius machine or This device) — whether it is reachable, its platform and home folder, and a command box that runs a shell command on it through Pi Roam's own machine connections. Every run is written to the shared audit trail.

## What it gives you

- **`hyp.fleet.node`** — a thing per machine: state `{ machine, folder, label }` (`machine` = the machine thing's id: a Radius machine or This device; `folder` = default working folder).
- **Make form**: Machine (thing id), Folder and Label.
- **Server methods**:
  - `status()` → `{ ok, platform, home }` — reaches the machine through the environments plugin's machine connection (`MachineConnections` / `reachMachine`; the same connection sessions and subagents use) and answers its platform and home folder; an unreachable machine is an error.
  - `run({ command, cwd?, timeoutMs? })` → `{ exitCode, output, durationMs }` — runs a command on the machine in `cwd` (or the node's folder), output capped at 20 000 characters; a non-zero exit code is a result, not an error.
- **Ticks**: `read` (Viewer) — machine, folder, label, status; `operate` (Participant) — run.
- **`hyp.fleet.job`** — one command to run on every fleet node at its own workspace: state `{ command, label, home }`, method `run({ command?, timeoutMs? })` → every node's `{ name, ok, exitCode, output, durationMs, error? }`; the job view has **Run on all nodes**. Nodes are registered automatically when their cards are made (and removed when deleted).
- **Node view**: label, machine id, folder, status line (`reachable · posix · /home/user` or `unreachable: …`), a **Check** button, and the command box with **Exit code** and **Output**.
- **Audit**: every run appends one line to the shared hash-chained trail (`~/.config/pi/hyp-audit/events.jsonl`, `OLU_AUDIT_EVENTS` overrides): action `fleet.run`, subject = node label (or machine id), detail `<command> -> exit <code>` or `<command> -> failed: <why>`.

## Quickstart

1. Find the machine thing ids on this Pi: e.g. This device (`pi.environments.this-device`) or a Radius machine (`pi.radius.machine`, one per machine in your Radius org — the same machines subagents can be placed on).
2. Make a `hyp.fleet.node`: `machine` = that thing id, `folder` = e.g. `C:\\Users\\ZedAi` on a Windows box or `/Users/you` on a Mac, `label` = the name you want on the card.
3. Open the card: **Check** says whether the machine is reachable and its platform/home; type a command and **Run** — it executes on that machine and the result (exit code and output) comes back; the run is in the audit trail.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
