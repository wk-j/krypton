# kwf E2E Runtime — Implementation Spec

> Status: Implemented
> Date: 2026-11-30
> Milestone: Standalone workflow instructions
> Builds on: 0328 (`#e2e` commands, Adapter Contract v1) · 0355 (system map) · 0406 (`kwf`)

## Problem

`kwf` (0406) excludes `e2e` because `#e2e` is half instructions and half a
runtime that lives in the Krypton app (`src-tauri/src/e2e.rs`). An agent working
outside Krypton can therefore neither set up e2e for a repo, nor run a case with a
trustworthy record, nor produce runs a valence report accepts.

## Solution

Add one executing namespace, `kwf e2e <subcommand>`, that mirrors `#e2e` one to
one and implements Adapter Contract v1 in TypeScript inside the `kwf` tarball.
It reads and writes the same files in `.krypton/e2e/` as Krypton does, so a
project is interchangeable between Krypton, `kwf` and valence. `kwf prompt`
stays instruction-only; only `kwf e2e` spawns processes and writes files.

The runtime is a TypeScript port, not a Rust binary: 0406 promises a Node-only
tarball that needs neither Rust nor Krypton. Drift between the Rust, Go (valence)
and TypeScript validators is held by one conformance fixture file that the Rust
and TypeScript tests both assert.

## Research

**Krypton runtime (`src-tauri/src/e2e.rs`, 4,499 lines; tests from `:3184`)**

- Tauri coupling is thin: six `#[tauri::command]` wrappers (`:2773-2830`) and one
  `tauri::async_runtime::spawn` in `cancel_launch` (`:2041`). Everything else is
  plain functions: `parse_manifest` (`:138`), `validate_case_list` (`:316`),
  `validate_result` (`:537`), `validate_history` (`:664`), `parse_map` (`:934`),
  `launch_run_info` / `krypton_runs` / `merge_runs` (`:1320-1470`),
  `merge_params`, `build_run_argv`, `allocate_launch_id`, `case_hash` (`:1599`),
  `run_launch` (`:1906`), `gather` (`:2068`), `find_run` (`:2329`),
  `adapter_check` (`:2478`).
- The active launch is in-memory (`E2eState.active`, one per root). A second
  launch answers `busy`. Nothing on disk says a launch is running; a `start`
  ledger line without `finish` reads as `INTERRUPTED`.
- Children run through `child_process::login_command`: login-shell env, stdin
  null, own process group; cancel is SIGTERM to the group, SIGKILL after 5 s.
  The login env exists because a macOS GUI app has no shell env (`pty.rs:26-59`).
- `CONTRACT.md` and `BOOTSTRAP.md` are Rust string constants (`:2831`, `:3108`),
  written by `write_guides` on every `#e2e init`.
- `e2e_adapter_check` is an MCP tool served by `hook_server.rs`; its body is
  `adapter_check`. The explorer page (`#e2e open`, 0329) is a React surface
  served by Krypton's loopback server.

**Frontend (`src/acp/`)**

- `e2e-command.ts` is a pure module: grammar (`parseE2eCommand`), the `E2eStatus`
  types, and every text formatter (`formatE2eStatus`, `formatE2eCaseDetail`,
  `formatE2eRunSummary`, `renderE2ePrompt`, `githubRepoUrl`). Three strings
  hard-code `#e2e` (`:106`, `:288`, `:382`).
- `harness-e2e-controller.ts` (277 lines) is the orchestration to mirror: `run all`
  stops on a failed invoke or a cancel, not on FAIL/BLOCKED; `case`/`report`
  render `create_prompt`/`report_prompt` from the manifest; the issue URL comes
  from the labelled issue list, else the `origin` remote, else `#N`.

**kwf (`workflows-cli/`)**

- `cli.ts` knows `list | show | prompt`; `registry.ts` holds `WORKFLOWS` and
  `EXCLUSIONS` (`e2e: 'Requires Krypton prepared contracts and test runtime'`).
  `src/workflows/prompts.test.ts:30` forces every `HASH_COMMANDS` name into
  exactly one of the two.
- The Vite library build bundles imports and leaves only `node:` external, so a
  bundled TOML parser adds no runtime dependency to the tarball.

**valence (`~/Source/valence/internal/krypton/`)**

- `contract.go` and `runs.go` are a Go port of the same rules ("a run Krypton
  accepts is accepted here with the same verdict"). valence reads `project.toml`,
  adapter `list`/`history`, `launches.jsonl` and `runs/<launchId>/`.
- It relies on one invariant: only the **last** `start` may still be running; any
  earlier `start` without `finish` is uploaded as `INTERRUPTED`, and an uploaded
  run is never replaced. Two concurrent launches would break this.
- Ledger launches show as origin `krypton` with git state, argv, exit code and
  log. `kwf` writing the same ledger needs no valence change.

**Alternatives rejected**

1. **Rust binary sharing `e2e.rs`.** One validator, but the tarball would need a
   per-platform binary or a Rust toolchain, against 0406's distribution choice.
2. **Instruction-only `run` (agent runs the adapter).** Rejected in 0328: the
   record is whatever the model reports, with no argv, commit or exit code.
3. **Depend on `valence check` for validation.** Makes a second tool mandatory
   and gives no runner or ledger.
4. **Porting the explorer page.** It needs a server and the React loopback app.

## Prior Art

| Tool | Implementation | Notes |
|------|----------------|-------|
| Playwright | `npx playwright test` runs and writes a report folder; `show-report` serves it | Runner CLI and viewer are separate commands |
| Allure | Framework adapters write `allure-results`; `allure serve` renders them | Normalized result files are the interface between tools |
| valence | `valence check` / `push` re-implement Contract v1 in Go and read the project's files | A second implementation kept honest by copied fixtures |
| execa | Spawns `detached` so the child leads its process group, then signals `-pid` | The Node way to kill an adapter and its descendants |

**Krypton delta.** Same contract, files and words as `#e2e`; the difference is a
shell entry point and a lock file in place of in-memory state. Viewing is left to
valence or `status`, as Playwright separates running from reporting.

## Command Contract

```sh
kwf e2e [status [<case>]] [--json]
kwf e2e run <case|all> [k=v…] [--fresh] [--json]
kwf e2e rerun [--json]
kwf e2e cancel
kwf e2e check [--result <path>] [--json]
kwf e2e init [<hint>]
kwf e2e case <issue-number>
kwf e2e report <case|runId>
```

Every subcommand takes `--root <dir>` (default: cwd; no upward search).
Grammar for `status`, `run`, `rerun`, `cancel`, `case`, `report` is
`parseE2eCommand`, unchanged.

| Subcommand | Does | stdout | Exit |
|---|---|---|---|
| `status` | `gather`: manifest, `list`, `history`, ledger, git marks, labelled issues | the `#e2e status` text | 0; 1 when not initialized or errors |
| `run <case>` | foreground launch; blocks until the adapter exits | run summary | 0 PASS; 1 any other verdict |
| `run all` | each listed case in order; stops on launch failure or cancel | one summary per case | 0 only when all PASS |
| `rerun` | replays the last `start` line's argv and params | run summary | as `run` |
| `cancel` | signals the active launch (see Launch lock) | `cancelling <launchId>` / `no e2e run is active` | 0 |
| `check` | `adapter_check`; replaces the `e2e_adapter_check` MCP tool | `ok`, errors, warnings | 0 ok; 1 errors |
| `init` | writes `CONTRACT.md` + `BOOTSTRAP.md`, prints the Initialize prompt | instructions for the agent | 0 |
| `case` | renders `create_prompt` | instructions for the agent | 0; 1 when unset |
| `report` | `find_run` (materializes an `ext` Result), renders `report_prompt` | instructions for the agent | 0; 1 when unset / no issue |

Usage errors exit 2. `--json` wraps `E2eStatus`, `E2eRunInfo` (array for
`run all`) or `E2eAdapterCheck` in the 0406 envelope with `command: 'e2e'`.
`kwf e2e open` exits 2: "the explorer page needs Krypton; use `kwf e2e status
<case>` or a valence report". `kwf prompt e2e …` exits 2 and names `kwf e2e`.

## Design

### Module layout

- `src/workflows/e2e/contract.ts` — pure validators and derivations, ported
  function for function with the same error strings: manifest, case list, Result
  (incl. rev 5 fields), history, map, `launchRunInfo`, `kryptonRuns`,
  `extRunInfo`, `mergeRuns`, `mergeParams`, `buildRunArgv`, `checkResultRefs`,
  `checkResultAt`. No `node:` imports; takes parsed values.
- `workflows-cli/src/e2e/` — the Node side: `fs.ts` (paths, ledger append with
  `O_APPEND`, launch id, case hash, log prune), `process.ts` (spawn, capped
  capture, 60 s timeout, group signals), `lock.ts`, `gather.ts`, `commands.ts`.
- Types and formatters are imported from `src/acp/e2e-command.ts`. Its three
  hard-coded `#e2e` strings become a `prefix` parameter defaulting to `#e2e`;
  `kwf` passes `kwf e2e`. Harness output stays byte-identical.
- TOML (manifest, maps) is parsed with `smol-toml`, a devDependency bundled into
  `dist/cli.mjs`. Syntax-error text differs from Rust's `toml` crate; validation
  messages do not.

### Guides: one source

Move the two Rust constants to `src-tauri/src/e2e-contract.md` and
`src-tauri/src/e2e-bootstrap.md`, loaded with `include_str!` (as
`trail-guide.md` is). `kwf` imports the same files with Vite `?raw` and writes
them byte-identical, so a later `#e2e init` in Krypton changes nothing.

`e2eInitPrompt` gains the 0406 `WorkflowPromptOptions` parameter. The portable
branch replaces three things and adds one sentence: "`kwf` just wrote" for
"Krypton just wrote"; `kwf e2e check --result .krypton/e2e/smoke-result.json`
for the `e2e_adapter_check` call; `kwf e2e run` / `status` for `#e2e run` /
`status`; and "where the guides say `#e2e <x>` or `e2e_adapter_check`, use
`kwf e2e <x>` and `kwf e2e check`".

### Launch

```
1. Agent runs `kwf e2e run <case> [k=v…] [--fresh]` in the project root.
2. Load manifest; run `<adapter…> list`; find the case; merge params; build argv.
3. Take the launch lock (fail "busy" when a live launch holds it).
4. Allocate launchId; mkdir runs/<launchId>/; append the `start` line
   (argv, params, git sha/branch/dirty, caseHash).
5. Spawn argv: cwd = root, stdin ignored, detached (own process group),
   env = process.env + KRYPTON_E2E_RESULT=<abs>/runs/<launchId>/result.json.
6. Pump stdout+stderr into runs/<launchId>/log (5 MB cap, then "[truncated]").
7. On exit append the `finish` line (exitCode, cancelled); release the lock.
8. Print formatE2eRunSummary(launchRunInfo(...)); exit by verdict.
```

Environment: `kwf` runs inside the agent's shell, which already has the user's
environment, so it inherits `process.env` and spawns no login shell. A bare
`adapter[0]` resolves on `process.env.PATH`.

### Launch lock

`.krypton/e2e/active.json`, created with the exclusive flag (`wx`):

```ts
interface ActiveLaunch {
  owner: 'kwf' | 'krypton';
  pid: number;        // the process that owns the launch
  pgid: number | null; // the adapter's process group, set after spawn
  launchId: string;
  caseId: string;
  startedAt: string;  // RFC 3339
}
```

- A lock whose `pid` is not alive (`process.kill(pid, 0)` → `ESRCH`) is stale:
  it is removed and the launch proceeds. Its `start` line already reads as
  `INTERRUPTED`, as today.
- `kwf e2e cancel` on a `kwf` lock sends SIGTERM to `pid`. The owning process
  marks the launch cancelled, SIGTERMs the group, SIGKILLs it after 5 s, writes
  `finish` with `cancelled: true` and removes the lock. SIGINT/SIGTERM to the
  owner (Ctrl-C, an agent's tool timeout) takes the same path.
- `status` reports a live lock as `activeLaunch` and leaves that `start` out of
  the runs, as Krypton does.
- **Krypton side (small Rust change in `run_launch` / `ActiveGuard`):** write the
  same file with `owner: 'krypton'` and remove it when the launch ends; answer
  `busy` when a live `kwf` lock exists. `kwf e2e cancel` on a Krypton-owned lock
  refuses with "launch owned by Krypton — use #e2e cancel". This keeps valence's
  one-active-launch invariant when both tools are used on one project.

### Conformance fixtures

`src/workflows/e2e/conformance.json`: an array of
`{ kind: 'manifest'|'caseList'|'result'|'history'|'map', input, errors: string[], warnings?: string[] }`,
seeded from the existing Rust unit tests. A Rust test (`include_str!`) and a
Vitest case each run every entry through their validator and compare the
messages exactly. A rule change that updates one side fails the other.

### kwf surface

- `cli.ts`: fourth command `e2e`; `HELP` states that `kwf e2e` runs the
  project's adapter, `git` and `gh`, and writes only under `.krypton/e2e/`.
- `registry.ts`: remove `e2e` from `EXCLUSIONS`; add a `RUNTIMES` list with one
  entry (name, summary, usage, prerequisites, effects
  `['runs-project-commands', 'local-writes']`). `list` and `show e2e` print it.
  The coverage test classifies every built-in as workflow, runtime or excluded.
- `README.md`: an "E2E" section, the changed safety statement, and the valence
  handoff (`valence check`, `valence push`).

## Affected Files

| File | Change |
|------|--------|
| `src/workflows/e2e/contract.ts`, `contract.test.ts`, `conformance.json` | New: pure Contract v1 port, fixtures |
| `src/workflows/prompts.ts`, `prompts.test.ts` | Portable branch of `e2eInitPrompt`; three-way coverage test |
| `src/acp/e2e-command.ts`, `e2e-command.test.ts` | `prefix` parameter on three strings |
| `workflows-cli/src/e2e/{fs,process,lock,gather,commands}.ts` + tests | New: Node runtime |
| `workflows-cli/src/{cli,registry}.ts` + tests | `e2e` command, `RUNTIMES`, help |
| `workflows-cli/package.json`, `package-lock.json`, `README.md` | `smol-toml` devDependency; docs |
| `src-tauri/src/e2e.rs` | Guides via `include_str!`; conformance test; write/honor `active.json` |
| `src-tauri/src/e2e-contract.md`, `e2e-bootstrap.md` | New: the guide text, moved unchanged |
| `docs/0406-portable-workflow-cli.md`, `docs/0328-harness-e2e-commands.md`, `docs/README.md` | "Later" notes and index entry |

## Edge Cases

- **Not initialized / broken manifest:** `status` prints the same text as `#e2e`
  with `kwf e2e init` as the hint; `run` exits 1 with the manifest errors.
- **Adapter writes no Result or an invalid one:** verdict `NO RESULT` /
  `INVALID RESULT`, exit 1; the ledger still gets `start` and `finish`.
- **Spawn fails:** the error goes to the run log and stderr; `finish` is written
  with `exitCode: null`.
- **Owner killed with SIGKILL:** no `finish` line and a stale lock; the next
  command clears the lock and the launch shows `INTERRUPTED`. The orphaned
  adapter group is not killed; `cancel` kills it by `pgid` when the lock is stale.
- **`gh` missing or unauthenticated:** `issuesError` in `status`, as today;
  `case`/`report` fall back to the `origin` URL, then `#N`.
- **Not a git checkout:** `git` is `null` in the ledger line and marks are absent.
- **Windows:** process groups and signals are Unix-only, as in Krypton. `run`
  works without group kill; `cancel` exits 1 "not supported on this platform".
- **`--result` path:** confined to the root as `confine_result_path` does.
- **Secrets:** `kwf` adds nothing to the Result or log and prints no environment.

## Implementation Notes

Deviations from the draft, with reasons:

- **Sorted comparison.** The conformance tests compare messages exactly but in
  sorted order. Rust iterates JSON objects and TOML tables in key order; the port
  sorts keys to match, and sorting the lists keeps the fixture independent of
  that detail. `history` joins one item's errors into a single string, which is
  compared as written.
- **TOML integers.** `kwf` parses TOML with integers as `bigint`, so
  `version = 1.0` is rejected as it is in Rust.
- **`#e2e cancel` in Krypton stops a `kwf` launch** by sending SIGTERM to its
  owner (`cancel_foreign`), and `#e2e status` shows a `kwf` launch as the active
  one. `kwf e2e cancel` still refuses a Krypton-owned launch: the app has no
  signal that means "cancel this launch".
- **`kwf e2e cancel` on a stale lock** SIGTERMs the orphaned adapter group and
  clears the lock.
- **`CONTRACT.md`** gained one table row naming `active.json`.
- **Arguments with whitespace** are rejected for every subcommand except `init`,
  matching the `#e2e` grammar, which splits on whitespace.
- **Tests live in `workflows-cli/`** (`e2e/conformance.test.ts` and the installed
  tarball suite in `cli.test.ts`), not beside `contract.ts`: TOML parsing needs
  the CLI's bundled parser.

Verification (2026-11-30):

- Root `npm run check`; root Vitest 323 files, 3,945 tests passed.
- `workflows-cli`: `npm run check`; Vitest 123 tests passed, including the
  installed tarball driving a fake adapter through init, check, run, run all,
  rerun, status, case, report, busy, cancel from a second process, and stale and
  Krypton-owned locks.
- `cargo test --lib e2e`: 37 passed, including `e2e_contract_conformance_fixtures`
  and the lock test. `cargo clippy` clean; `rustfmt --check src/e2e.rs` clean.
- On this repository: `kwf e2e status` and `kwf e2e check` exit 0 over 2 cases;
  `valence check --root .` prints `problems: 0 current, 0 frozen; 0 warning(s)`.
- **Not exercised:** a real `kwf e2e run` against the live Krypton app, a
  `valence push` of a `kwf` launch, Krypton's `#e2e` in a rebuilt app with a
  `kwf` launch in progress, and Windows.

## Open Questions

None. Three choices above are mine and are the ones to overrule before approval:

1. TypeScript port inside `kwf`, not a Rust binary.
2. No `open`; valence or `status <case>` is the viewer.
3. Krypton also writes and honors `active.json` (the only app-side behaviour
   change). Without it, mixed use on one project can record a running launch as
   `INTERRUPTED` on valence.

## Out of Scope

A browser page or server in `kwf`; pushing to valence from `kwf`; Rails and the
other excluded workflows; Contract v2 or any change to the Result format; a
watch mode; parallel launches; npm publication.

## Resources

- [execa `kill-descendants.js`](https://app.unpkg.com/execa@10.2.0/files/lib/terminate/kill-descendants.js) — `detached` child as group leader, signal `-pid` to reach descendants.
- [smol-toml](https://npmjs.com/package/smol-toml) — dependency-free ESM TOML parser to bundle.
- `valence skill show` (installed valence) — what `check`/`push` read, the dedupe and one-active-launch rules.
- Internal: `src-tauri/src/e2e.rs`, `child_process.rs`, `pty.rs`; `src/acp/e2e-command.ts`, `harness-e2e-controller.ts`; `workflows-cli/src/`; `~/Source/valence/internal/krypton/{contract,runs}.go`; specs 0328, 0329, 0355, 0406.
