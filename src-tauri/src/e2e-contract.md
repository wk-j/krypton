# Krypton E2E Adapter Contract v1

> Written by Krypton on every `#e2e init`. Do not edit — it is overwritten.
> Krypton's validator is the source of truth; `e2e_adapter_check` runs it.

Krypton runs and tracks this project's end-to-end tests from the ACP Harness
(`#e2e status`, `#e2e run`, `#e2e rerun`, `#e2e cancel`, `#e2e report`). It does
not know your test stack. It talks to one **adapter** — a command you provide —
through three subcommands and one normalized **Result** JSON per run.

## Files in `.krypton/e2e/`

| File | Written by |
|---|---|
| `CONTRACT.md`, `BOOTSTRAP.md` | Krypton (every `#e2e init`) |
| `PLAN.md` | the lane (Bootstrap mode only); Krypton never reads it |
| `project.toml` | the lane or the user |
| adapter files (optional; the adapter may live elsewhere in the repo) | the lane or the user |
| `launches.jsonl`, `runs/<launchId>/result.json`, `runs/<launchId>/log` | Krypton |
| `active.json` | Krypton or `kwf e2e`, only while a launch runs (the launch lock); never commit it |

## Manifest: `.krypton/e2e/project.toml`

```toml
version = 1                                     # required, must be 1
name = "my-app e2e"                             # required, non-empty
adapter = ["node", ".krypton/e2e/adapter.mjs"]  # required argv prefix, run with cwd = repo root
history = true                                  # optional (default false): adapter implements `history`
issue_label = "type: Automate E2E"              # optional: GitHub label of e2e issues (status marks)
create_prompt = "Write the e2e case for {issue_url} following e2e/README.md."        # optional: `#e2e case <issue>`
report_prompt = "Post run {run_id} ({result_path}) as a comment on {issue_url}; the comment must contain {run_id}."  # optional: `#e2e report`
```

- `adapter` is a non-empty array of non-empty strings. `adapter[0]` is either a
  path containing `/` (relative to the repo root, or absolute) or a bare program
  name found on the user's login-shell `PATH`.
- Placeholders: `create_prompt` → `{issue}`, `{issue_url}`; `report_prompt` →
  `{issue}`, `{issue_url}`, `{run_id}`, `{result_path}`.
- Unknown keys are warnings, not errors.

## Subcommands

Krypton spawns `<adapter…> <subcommand> …` with the repo root as cwd, the
user's login-shell environment, **stdin closed** (no TTY — nothing may prompt),
and its own process group (cancel kills the whole group).

| Subcommand | Output | Rule |
|---|---|---|
| `<adapter…> list` | stdout: `{"version":1,"cases":[Case]}` | exit 0 within 60 s |
| `<adapter…> run <caseId> [--param k=v]…` | log on stdout/stderr; write the Result JSON to the file named by `$KRYPTON_E2E_RESULT` before exiting | exit code is informational |
| `<adapter…> history` | stdout: `{"version":1,"runs":[Result]}` — runs made outside Krypton | only when `history = true`; exit 0 within 60 s |

- `list` and `history` print **only** the JSON on stdout (diagnostics go to
  stderr). Non-zero exit or > 60 s is an error; Krypton shows the last 20
  stderr lines.
- `run` receives each parameter as a separate `--param` `key=value` pair,
  sorted by key. It must accept any parameter the case declares in `params` or
  `fresh`.
- `$KRYPTON_E2E_RESULT` is an absolute path. Create its parent directory if it
  does not exist. A run that writes no Result shows as `NO RESULT`; an invalid
  one as `INVALID RESULT`.
- Krypton captures stdout+stderr of `run` into `runs/<launchId>/log` (5 MB cap).

## Case (one entry of `list`)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Krypton e2e case list v1",
  "type": "object",
  "required": ["version", "cases"],
  "properties": {
    "version": { "const": 1 },
    "cases": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "title"],
        "properties": {
          "id": { "type": "string", "minLength": 1, "pattern": "^[^-]", "description": "unique across the list; must not start with '-'" },
          "title": { "type": "string", "minLength": 1 },
          "code": { "type": "string", "description": "short human code, e.g. a test-plan id" },
          "issue": { "type": "integer", "minimum": 1, "description": "GitHub issue number this case covers" },
          "params": { "type": "object", "additionalProperties": { "type": ["string", "number"] }, "description": "declared parameters and their defaults" },
          "fresh": { "type": "object", "additionalProperties": { "type": "string" }, "description": "params that request single-use data, used by `#e2e run --fresh`" },
          "files": { "type": "array", "items": { "type": "string", "description": "repo-relative path (file or directory); no absolute paths, no '..'" } },
          "map": { "type": "string", "description": "repo-relative path to the case's system map (TOML); no absolute paths, no '..'" }
        }
      }
    }
  }
}
```

- `files` lists the case's own source (e.g. `["e2e/cases/1331"]`). Krypton
  hashes them to mark a case `edited` since its last PASS and `uncommitted`
  when git shows changes.
- `fresh`: `#e2e run <case> --fresh` starts from the case's `fresh` map, then
  explicit `k=v` arguments override it. Use it for single-use data, e.g.
  `{"tempRpNo": "new"}` meaning "create a new record instead of reusing one".
- `map` (optional) points at the case's system map (see "Map file"). Cases
  may share one file.

## Result (written by `run`, items of `history`)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Krypton e2e Result v1",
  "type": "object",
  "required": ["version", "caseId", "runId", "verdict", "startedAt", "finishedAt", "checks"],
  "properties": {
    "version": { "const": 1 },
    "caseId": { "type": "string", "minLength": 1 },
    "runId": { "type": "string", "minLength": 1, "description": "the adapter's own id, unique per case and stable" },
    "verdict": { "enum": ["PASS", "FAIL", "ERROR", "BLOCKED"] },
    "startedAt": { "type": "string", "format": "date-time", "description": "RFC 3339" },
    "finishedAt": { "type": "string", "format": "date-time", "description": "RFC 3339" },
    "env": { "type": "string", "description": "target environment name" },
    "versions": { "type": "object", "additionalProperties": { "type": "string" }, "description": "component → version under test" },
    "params": { "type": "object", "additionalProperties": { "type": ["string", "number", "boolean"] } },
    "checks": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["label", "status"],
        "properties": {
          "group": { "type": "string" },
          "label": { "type": "string", "minLength": 1 },
          "status": { "enum": ["pass", "fail", "skip", "blocked", "info"] },
          "detail": { "type": "string" },
          "at": { "type": "string", "description": "id of the map node this check is about: the node it proves when it passes, the node where the failure was found when it fails" },
          "kind": { "enum": ["precondition", "step", "expect"], "description": "precondition: the environment or test data is ready; step: something the harness did to the system; expect: one expected result" },
          "step": { "type": "string", "pattern": "^[a-z0-9][a-z0-9._-]{0,47}$", "description": "on a kind step check: declares the step; on any other check: links it to that step" },
          "target": {
            "type": "object",
            "required": ["type", "name"],
            "properties": {
              "type": { "enum": ["http", "db", "log", "file", "ui", "cli", "process", "other"] },
              "name": { "type": "string", "minLength": 1, "maxLength": 200, "description": "one line, e.g. POST /orders, app.orders, api application.log" }
            }
          },
          "params": { "type": "object", "additionalProperties": { "type": ["string", "number", "boolean"] }, "description": "inputs the step sent, or the keys a read used" },
          "evidence": {
            "type": "object",
            "required": ["artifact"],
            "properties": {
              "artifact": { "type": "string", "minLength": 1, "description": "label of an entry in artifacts" },
              "pointer": { "type": "string", "pattern": "^(/.*)?$", "description": "RFC 6901 JSON Pointer into a .json artifact" }
            }
          },
          "expected": { "type": "string", "description": "what the check wanted; JSON text for structured values" },
          "actual": { "type": "string", "description": "what the check saw; JSON text for structured values" }
        }
      }
    },
    "artifacts": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["label", "path"],
        "properties": { "label": { "type": "string", "minLength": 1 }, "path": { "type": "string", "minLength": 1 } }
      }
    },
    "message": { "type": "string" }
  }
}
```

## Check fields

Only `label` and `status` are required. A reader ignores a field it does not
know, so write what your runner already records.

| Field | Meaning |
|---|---|
| `group` | The section the check belongs to, e.g. the expected result a set of checks proves. The role goes in `kind`, not here. |
| `detail` | One line saying what was observed. Keep it even when `expected`/`actual` are set: `#e2e status` shows only `detail`. |
| `at` | The map node the check is about (see "Map file"). |
| `kind` | `precondition`: the environment or test data is ready (a failure is `blocked`). `step`: something the harness did to the system, such as an API call, a file drop or a UI action. `expect`: one expected result. A note (`status: "info"`) needs no `kind`. |
| `step` | On a `kind: "step"` check, declares the step; the key is unique in the Result. On any other check, links it to that step, so a reader shows each call with the checks about it. |
| `target` | What the check called or read: `type` (`http`, `db`, `log`, `file`, `ui`, `cli`, `process`, `other`) and `name` (`POST /orders`, `app.orders`, `api application.log`). |
| `params` | The inputs the step sent (the key fields of the request), or the keys a read used. Scalars only. |
| `evidence` | Where the raw material is: `artifact` is the `label` of an entry in `artifacts`; `pointer` is a JSON Pointer (RFC 6901) into it when it is a `.json` file. Put large bodies there, not in the check. |
| `expected`, `actual` | What the check wanted and what it saw, as text (JSON text for structured values). |

`e2e_adapter_check` reports a `step` declared twice, a link to an undeclared
step and an `evidence.artifact` that is not an artifact label, and warns about a
`precondition` with status `fail`.

One call and two checks about it:

```json
[
  { "kind": "step", "step": "create-order", "label": "create an order", "status": "pass", "detail": "201",
    "target": { "type": "http", "name": "POST /orders" },
    "params": { "sku": "A-1", "qty": 2 },
    "evidence": { "artifact": "evidence", "pointer": "/calls/create-order" } },
  { "kind": "expect", "step": "create-order", "group": "1. an order is created", "label": "HTTP status",
    "status": "pass", "detail": "= 201", "expected": "201", "actual": "201",
    "target": { "type": "http", "name": "POST /orders" } },
  { "kind": "expect", "step": "create-order", "group": "1. an order is created", "label": "one row in orders",
    "status": "pass", "detail": "rows=1", "expected": "1", "actual": "1",
    "target": { "type": "db", "name": "app.orders" }, "params": { "sku": "A-1" } }
]
```

## Map file

A case may point `map` at a small TOML picture of the system under test.
`#e2e open` draws it with one pin per (`at`, `group`) of the run's checks.

```toml
version = 1                 # required, must be 1
direction = "LR"            # optional: LR (default) | TB

[[group]]                   # optional; drawn as a box; no nesting
id = "rust"
label = "Rust · control.rs"

[[node]]
id = "validate"             # ^[a-z0-9][a-z0-9._-]{0,47}$, unique
label = "request check"     # "\n" breaks a line; ≤ 3 lines of ≤ 60 chars
group = "rust"              # optional, must name a group
shape = "box"               # box (default) | gate | store | actor
source = "src-tauri/src/control.rs:264"  # optional, one line ≤ 200 chars

[[edge]]
from = "harness-directory"  # must name a node
to = "axum"                 # must name a node
label = "acp_control_reply" # optional; same line rules as node labels
kind = "reply"              # flow (default) | reply | refused
```

- Limits: file ≤ 64 KiB; ≤ 60 nodes, ≤ 120 edges, ≤ 20 groups. Node and group
  labels are required.
- Edge kinds: `flow` is a step a request takes. `reply` is a response going
  back; it is drawn but not followed when Krypton decides which nodes a check
  reaches. `refused` is a connection the system must refuse, drawn with a cross.
- A check's `at` must be the id of a node in its case's map;
  `e2e_adapter_check` reports any other `at` as an error.
- Unknown keys are warnings, not errors.

## Rules

- **Paths** (`files`, `map`, `artifacts[].path`) are relative to the repo root.
- **runId** is the adapter's own id, unique per case and stable: the same run
  reported by `run` and later by `history` must carry the same `runId`, because
  Krypton dedupes by `(caseId, runId)`. A timestamp like `20261023T082053Z` works.
- **Verdicts.** `PASS` every expected result held. `FAIL` the app was exercised
  and at least one expected result did not hold. `BLOCKED` a precondition failed
  (environment down, missing data or secret) and the app was never exercised —
  never report that as `FAIL`. `ERROR` the harness itself broke.
- **Checks.** One check per expected result (`kind: "expect"`), in order;
  `group` is the section. `detail` says what was observed. `info` is for
  notes, not assertions. See "Check fields".
- **Secrets** come from environment variables; never write their values into
  the Result (`target`, `params`, `expected` and `actual` included), the log or
  the repo. Write a URL that carries a token as its template (`/items/{token}`).
- Nothing may wait for input: stdin is closed. SSH must use keys/agent
  (`BatchMode=yes`).

## Smoke procedure (end of `#e2e init`)

1. Run the first case through the adapter exactly as Krypton would:

   ```sh
   KRYPTON_E2E_RESULT=.krypton/e2e/smoke-result.json <adapter…> run <first case id>
   ```

2. Call the MCP tool `e2e_adapter_check` with
   `{"result_path": ".krypton/e2e/smoke-result.json"}`.
3. Fix every reported error and repeat until it returns `"ok": true`.

Any verdict is acceptable for the smoke run: `BLOCKED` because the environment
is down still proves the wiring.
