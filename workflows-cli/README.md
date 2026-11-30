# kwf — Krypton Workflows

Portable Krypton workflows for AI coding agents. **`kwf list`, `show` and `prompt`
print instructions; they do not execute tasks, call a model, or control Krypton.**
One command is a runtime: **`kwf e2e` runs a project's end-to-end tests** (see
[E2E](#e2e)). Node >=22.12 is required. Krypton does not need to be installed or
running.

## Build and install

From the Krypton checkout:

```sh
make install-kwf
```

This installs `kwf` globally without building the desktop app. To build and pack
manually instead:

```sh
cd workflows-cli
npm ci
npm test
npm pack
```

Install the resulting local tarball wherever you run your coding agent:

```sh
npm install --global ./krypton-workflows-0.1.0.tgz
kwf list
```

You can also run `node dist/cli.mjs` after `npm run build`. The tarball is
self-contained; it does not need this checkout, Rust, Tauri, or development
dependencies. This private package is not published to the npm registry.
License: Apache-2.0, included at `dist/LICENSE`.

## Use in another coding agent

Tell the agent:

> Run `kwf show analyze-github-issue`, then
> `kwf prompt analyze-github-issue owner/repo#123`. Read stdout and follow those
> instructions using your own tools and normal approval requirements.

```sh
kwf list
kwf show wiki
kwf prompt wiki "Focus on architecture decisions"
kwf prompt recall "Why do we use this database?"
kwf prompt fix-github-issue owner/repo#123
kwf prompt create-github-issue "Describe the bug here" -R owner/repo
kwf prompt learn abcdef123 --repo my-project --output docs/learning.md
kwf prompt timeline trace "authentication changes"
kwf prompt handoff --output notes/handoff.md
kwf prompt resume --handoff-file notes/handoff.md
kwf prompt daily 2026-11-30 --evidence-file notes/evidence.md
kwf prompt tag-github-issue owner/repo#123 "kind: bug"
kwf prompt attach-issue-artifact owner/repo#123 root-cause.md
kwf prompt post-github-comment owner/repo#123
kwf prompt handle-github-issue owner/repo#123
kwf prompt wiki --json
```

The 14 workflows above are the instruction catalog; `list` also shows the `e2e` runtime. `list`/`show` expose prerequisites,
effects and adaptations. Quote text containing spaces. `--` ends option parsing,
e.g. `kwf prompt wiki -- --json` uses `--json` as a hint, not an output flag.
An optional leading `#` must be quoted: `kwf show '#wiki'`.

`--output` tells the **agent** where to write; the CLI never writes that path.
Relative paths use the invoking project directory. `--handoff-file` and
`--evidence-file` read exactly the selected regular UTF-8 file (non-empty, <=1 MiB).
Their contents appear in stdout: do not supply secret material or log the output
to an inappropriate location. The CLI does not redact arbitrary user content.

GitHub workflows require the executing agent's authenticated `gh` CLI. Several
instruct it to publish labels, issues, comments or artifacts immediately; consult
`show` for effects. Rendering a prompt performs **no GitHub action**. The agent's
policies and approvals still apply. Artifact upload requires GitHub preview access.

## E2E

`kwf e2e` is Krypton's `#e2e` command family as a shell command. It implements
the Krypton E2E Adapter Contract v1 and reads and writes the same files under
`.krypton/e2e/` as the Krypton app, so one project works with Krypton, `kwf` and a
[valence](https://github.com/wk-j/valence) report alike.

```sh
kwf e2e init "use the API tests"   # writes CONTRACT.md + BOOTSTRAP.md, prints setup instructions
kwf e2e check --result .krypton/e2e/smoke-result.json   # validate manifest, adapter, a Result
kwf e2e status                     # cases, last verdicts, marks
kwf e2e status <case>              # one case's last runs and failed checks
kwf e2e run <case> [k=v…] [--fresh]
kwf e2e run all [--fresh]
kwf e2e rerun                      # replay the last launch exactly
kwf e2e cancel                     # from another shell: stop the running launch
kwf e2e case 123                   # print the manifest's create_prompt for issue 123
kwf e2e report <case|runId>        # print the manifest's report_prompt for a run
```

Every subcommand takes `--root <dir>` (default: the current directory; there is no
upward search) and, except `init`/`case`/`report`'s plain text, `--json`.

- **`run` blocks until the adapter exits** and records the launch: argv, params,
  git commit, case hash, exit code, the log (`runs/<launchId>/log`, 5 MB cap) and
  the Result the adapter wrote to `$KRYPTON_E2E_RESULT`. Exit code **0** only for a
  `PASS` verdict (for `run all`: every case), otherwise **1**.
- **`init`, `case` and `report` print instructions** for the agent to follow, like
  `kwf prompt`. `init` also writes the two guide files.
- **One launch per project.** `.krypton/e2e/active.json` exists while a launch
  runs; Krypton honours the same file. A second `run` answers `busy`. Ctrl-C or
  `kwf e2e cancel` stops the adapter's whole process group (SIGTERM, SIGKILL after
  5 s) and records the launch as `CANCELLED`. Cancel is not available on Windows.
- **Environment.** The adapter inherits the environment of the shell that ran
  `kwf`, with stdin closed. No login shell is spawned.
- **What it runs.** The project's adapter (`list`, `history`, `run`), `git` (commit
  marks) and, when the manifest sets `issue_label`, `gh issue list`. It writes only
  under `.krypton/e2e/`.
- **No explorer page.** `kwf e2e open` is not available; read runs with
  `kwf e2e status <case>`, or publish them with `valence check` / `valence push`.

## Portability limits

- Wiki and handoff writing need the host conversation; they ask for context if it
  is absent. No automatic access to Krypton's transcript or global memory.
- Handoffs are explicit Markdown files, not Krypton/Xenon records.
- Daily uses supplied evidence, not collected telemetry. It produces a reply only.
- Analysis writes `.krypton/analyses/<owner>/<repo>/<number>/` as a local folder
  convention. It **does not generate or validate a Krypton bug trail**. The agent
  must not stage or commit the bundle; another project may not gitignore it.
- Several original workflows request **natural Thai output**, retaining technical
  terms in English. This policy is preserved; a translation option is not included.
- Reviews, Polly/Debby/Salty, global lessons, Rails, dispatch, publishing, and
  UI/session operations are excluded because their runtime is not portable.
  External tldraw integration is deferred. Unsupported names explain the reason.

## Output and errors

Plain `prompt` output contains only instructions and a final newline. `--json`
returns `{ schemaVersion: 1, cliVersion, command, data }`.
For `list`, `data` is metadata records; `show` returns one record; `prompt` returns
`{ name, prompt, prerequisites, adaptations, effects }`.

Exit codes: **0** success, **2** usage/validation/unsupported workflow, **1** input
file or operational error. Errors go to stderr and leave stdout empty; with
`--json`, stderr is `{ schemaVersion: 1, error: { code, message } }`.

`list`, `show` and `prompt` make no network requests, execute no shell commands,
discover no credentials/configuration, and change no agent configuration.
`kwf e2e` is the exception described above.
