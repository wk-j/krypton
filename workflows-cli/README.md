# kwf — Krypton Workflows

Portable instructions for AI coding agents. **`kwf` prints instructions; it does
not execute tasks, call a model, or control Krypton.** Node >=22.12 is required.
Krypton does not need to be installed or running.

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

The 14 workflows above are the v1 catalog. `list`/`show` expose prerequisites,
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
- Reviews, Polly/Debby/Salty, global lessons, Rails, e2e, dispatch, publishing, and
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

The CLI makes no network requests, executes no shell commands, discovers no
credentials/configuration, and changes no agent configuration.
