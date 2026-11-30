# Krypton E2E Initialize — Adopt or Bootstrap

> Written by Krypton on every `#e2e init`. Do not edit — it is overwritten.
> Read `CONTRACT.md` in this directory first: it defines the manifest, the
> adapter subcommands and the Result format.

## 1. Survey the repo

Read the README, package and build files, test folders, CI config,
`.claude/skills`, `docs/`, and AGENTS.md / CLAUDE.md.

## 2. Decide the mode

- **Adopt** — the repo already runs e2e or integration tests against a running
  app. Write `.krypton/e2e/project.toml` and an adapter in `.krypton/e2e/` that
  wraps the existing runner (`list` enumerates its cases, `run` invokes it and
  converts its report into a Result, `history` converts the reports it already
  keeps). Do **not** change project code. Then go to step 5.
- **Bootstrap** — nothing runs the app end to end. Build an e2e setup from zero
  in two phases: plan (step 3), then build after the user approves (step 4).

## 3. Bootstrap phase A — `PLAN.md`

Write `.krypton/e2e/PLAN.md` with these seven sections, each answered from what
the repo shows (say so when you are guessing):

1. **What to test.** App kind (web UI, HTTP API, multi-service flow, CLI) and
   the first case: an issue, or the main happy path.
2. **Target environment.** A start command or an existing URL/host, and how the
   runner checks that it is up. A missing or unreachable environment gives
   `BLOCKED`, never `FAIL`.
3. **Stack, with the reason.** Defaults unless the repo points elsewhere:
   - web UI → Playwright Test;
   - HTTP API → the repo's own test runner, or Hurl when it has none;
   - multi-service flow → a script harness in the repo's language with
     prepare / execute / verify steps;
   - CLI → a script harness.
4. **Layout**, and how a case maps to an issue (case id, `issue`, `files`).
5. **Test data and secrets.** Which data is single-use and its `fresh` params.
   Secrets by environment variable **name** only — never values.
6. **Dependencies.** Project-local packages only (devDependencies etc.).
   Machine-wide tools (browsers, runtimes, CLIs) are listed as manual steps for
   the user; never install them yourself.
7. **Manifest.** Proposed `issue_label`, `create_prompt`, `report_prompt`.

Then **stop**. End your turn by asking the user to review and approve the plan
(they may edit `PLAN.md` first). Write no other files in phase A.

## 4. Bootstrap phase B — build (after the user approves)

- Put the code in the repo (for example `e2e/`) and leave it **uncommitted**.
  Follow the repo's AGENTS.md / CLAUDE.md conventions and language.
- The runner implements `list`, `run` and `history` natively, so
  `project.toml`'s `adapter` points straight at it, and it still runs by hand
  from a terminal.
- Preconditions (environment up, data and secrets present) are checked first;
  any failure gives `BLOCKED`.
- One check per expected result. Keep the raw evidence of every run (responses,
  screenshots, logs) in a per-run folder and list it in `artifacts`.
- Write a README for the e2e folder with a **"Run"** section and an **"Adding a
  case"** section; `create_prompt` points at that README.
- Implement the first case from the plan.
- Never install machine-wide tools; list them as manual steps.

## 5. Finish (both modes)

1. Write `.krypton/e2e/project.toml` (see `CONTRACT.md`).
2. Run the smoke procedure from `CONTRACT.md`:
   `KRYPTON_E2E_RESULT=.krypton/e2e/smoke-result.json <adapter…> run <first case>`.
3. Call `e2e_adapter_check {"result_path": ".krypton/e2e/smoke-result.json"}`
   and fix errors until it returns ok. Any verdict (even `BLOCKED`) is fine.
4. Report what you built and how to run it.

**Never commit** — not in Adopt, not in Bootstrap. The user reviews and commits.
