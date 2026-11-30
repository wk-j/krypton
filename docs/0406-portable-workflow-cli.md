# Portable Workflow CLI — Implementation Spec

> Status: Implemented
> Date: 2026-11-30
> Milestone: Standalone workflow instructions

> Later: [0407](0407-kwf-e2e-runtime.md) (2026-11-30) adds `kwf e2e`, the one command that executes: it runs a project's e2e adapter and records launches under `.krypton/e2e/`. `list`, `show` and `prompt` stay instruction-only, and `e2e` leaves the exclusion map.

## Problem

Krypton's built-in workflow instructions are useful in other AI coding agents,
but their `#` entry points live in the harness. Some instruction builders also
assume Krypton tools, lane context, or files that the harness prepares.
Exporting the existing command manifest alone would expose unusable workflows.

## Solution

Add `kwf` (Krypton Workflows), an instruction-only Node CLI distributed as a local npm
tarball. It lists workflows, explains requirements, and renders instructions to
stdout. The calling agent performs the work with its own tools and permissions.
Krypton need not be installed or running; Node >=22.12 is required.

Share pure prompt builders with the app, using explicit harness/portable variants
where necessary. Do not copy prompt strings into the CLI or rewrite rendered
prompts with string replacement. This is not another agent runtime.

## Research

- `src/acp/hash-commands.ts` owns the command roster and `buildCommandManifest()`.
  Its `prompt` fields are reference examples with placeholders, not a callable
  argument schema. Some entries represent operations rather than instructions.
- `src/acp/harness-prompts.ts` already exports pure builders, but also imports the
  GenUI catalog. Keep GenUI at the app entry point and share the pure builders
  through `src/workflows/`; retain exports at the old path so consumers survive.
- GitHub verbs use the caller's `gh` tools already, but require `issue_progress`.
  Analysis additionally assumes `.krypton/analyses/TRAIL.md` and `trail_check`.
  The CLI must not tell an unrelated agent that those capabilities exist.
- `handoff` uses `handoff_set`; `resume` receives a document resolved by Krypton.
  Portable variants need explicit local file paths, not a fake local/Xenon identity.
- `daily` receives a Rust-generated evidence digest. The CLI can accept evidence
  supplied by the caller but cannot collect Krypton telemetry.
- Reviews and Polly/Debby/Salty use harness peers; lessons use global MCP storage;
  Rails and e2e combine instructions with runtime execution and prepared contracts.
  Defer these rather than silently turning them into different workflows.
- `verb-compose.ts` is pure and can be reused. Resolve composed GitHub verbs with
  the portable builders, not `injectableVerbPrompt`'s harness-only default lookup.
- Root npm package is private; Rust `kryptonctl` uses a running control server.
  Neither is the distribution boundary for a standalone prompt client.
- Existing prompts deliberately request Thai for several outputs. Preserve that
  policy and document it; this feature does not translate the workflow collection.

## Prior Art

| Product | Implementation | Implication |
|---------|----------------|-------------|
| Claude Code | Skills load instructions on demand; `/name` invokes a skill; dynamic shell output can provide context. | A host can read CLI stdout on demand instead of loading every workflow. |
| Codex | Skills package instructions/resources; explicit or implicit selection loads the full body progressively. | An instruction-only design is a conventional integration, without owning execution. |
| npm | `bin` installs a Node executable with platform-specific launchers; `files` limits tarball contents. | A packed bundle can work outside this checkout without shipping Tauri. |

**Krypton delta:** keep the shared built-in instruction source, but expose a
host-neutral shell interface. No agent-specific installer, MCP server, or skill
generator in this release. The CLI has keyboard/shell access only; no UI changes.

## Command Contract

```sh
kwf list [--json]
kwf show <workflow> [--json]
kwf prompt <workflow> [arguments/options] [--json]
kwf --help
kwf --version
```

`list` shows supported names, summaries, and prerequisites. `show` shows argument
grammar, behavior, adaptation notes, and requirements; it never emits a misleading
placeholder prompt. `prompt` validates concrete arguments and prints only the
rendered instruction text, with one final newline. No banners, ANSI styling,
telemetry, network access, shell execution, config discovery, or writes.

Flags are command-specific; unknown or duplicate singleton flags fail. `--`
ends option parsing. Text arguments must be shell-quoted when they contain spaces.
A leading `#` on a workflow name is accepted when quoted.

### Initial supported workflows

| Workflow | Arguments after its name | Portable behavior |
|----------|---------------------------|-------------------|
| `wiki` | `[<hint>]` | Existing `docs/wiki/` ingest rules; uses the host's current conversation. |
| `recall` | `<question>` | Existing read-only wiki query. |
| `learn` | `<sha> --repo <name> --output <path>` | Existing commit explanation; explicit output location, no vault discovery. |
| `timeline` | `trace <topic>` | Existing read-only trace; absent timeline records are an evidence gap, not a setup failure. |
| `handoff` | `--output <path>` | Agent writes/refreshes one Markdown handoff; no `handoff_set`. |
| `resume` | `--handoff-file <path>` | Embed caller-selected Markdown; verify checkout references before continuing. No automatic selection. |
| `daily` | `<YYYY-MM-DD> --evidence-file <path>` | Existing reply-only brief; no telemetry discovery or invented measurements. |
| `create-github-issue` | `<description> [-R <owner/repo>]` | Existing draft/create instructions, with honest host-agent attribution. |
| `analyze-github-issue` | `<issue-ref>` | Existing bundle investigation and GitHub label step; no mandatory Krypton bug-trail generation/validation. |
| `fix-github-issue` | `<issue-ref>` | Existing scoped fix in this agent/session, with build/test verification. |
| `tag-github-issue` | `<issue-ref> [<label>…]` | Existing label selection/application instructions. |
| `post-github-comment` | `<issue-ref>` | Existing comment instructions and publication warnings. |
| `attach-issue-artifact` | `<issue-ref> [<file-or-url>…]` | Existing preview-API protocol; bundle/named targets only, no active-ticket fallback. |
| `handle-github-issue` | `<issue-ref>` | Fully expanded portable analyze → conditional fix → comment instructions. |

Issue refs accept exactly `owner/repo#123` or an HTTPS `github.com/owner/repo/issues/123`
URL (optional trailing slash). Validate owner/repo segments and positive safe-integer
issue number before interpolating shell examples or bundle paths; reject credentials,
query strings, fragments, path traversal, shell metacharacters, and look-alike hosts.
No fetching or implicit active-ticket fallback. Validate `-R` by the same segment rules.
`learn` accepts a 7–40 hexadecimal commit ID; branch names are out of scope.
The repo name supplied to `learn` is metadata, not a working-directory selector.

`--output` is an instruction to the host agent, never a CLI write target. Relative
paths refer to the invoking project directory. Explicit input files are resolved
from the process cwd, must be regular files, valid UTF-8, non-empty, and <=1 MiB.
Read only those requested files; never scan the repository or home directory.
`daily` validates a real ISO calendar date; no implicit "today" timezone decision.

### Unsupported workflows

Unknown names fail with an available-name hint. Known built-ins outside the table
fail with a specific reason (UI/session operation, harness tool/runtime requirement,
or deferred external-app integration). Keep an explicit exclusion map and a test
covering every `HASH_COMMANDS` name so additions require a portability decision.

In particular, do not export `review`, `review-thread`, `polly`, `debby`, `salty`,
`lesson`, `rails`, `e2e`, `push`, or `dispatch-github-issue` as working instructions.
`draw` is independent of Krypton but requires another app; defer it in v1.
Do not claim multi-agent orchestration can be supplied by prompt text alone.

## Design

### Shared instruction layer

Move the pure builders/types into `src/workflows/prompts.ts`. Re-export their
existing names from `harness-prompts.ts`; leave the GenUI catalog-dependent
builders in place. The shared module has no DOM, Node, Tauri,
network, or filesystem imports. The CLI registry imports this layer directly.

Implementation refinement: retain the other pure harness-only builders alongside
the shared builders rather than splitting their interleaved declarations into
several modules. They are not exported as CLI workflows and tree-shake out of the
CLI bundle. This keeps the move mechanical; the pre-extraction manifest hash
guards every default harness prompt against accidental changes.

Add an optional final typed parameter to affected shared builders:

```ts
export interface WorkflowPromptOptions {
  runtime: 'harness' | 'portable';
}
```

Default remains harness. Branch explicitly at integration boundaries:
progress reporting becomes ordinary host-agent status; portable analysis omits
the trail step and declares that limitation; portable attribution names the actual
agent/model, not a hard-coded Claude identity; "lane" becomes "session" where needed.
GitHub workflows retain their existing publication intent and warnings.

Handoff writing shares the existing content/safety rules with a file-target variant.
Add a portable Markdown resume builder rather than fabricating the structured
`HandoffResumeDoc`. It shares stale-reference verification and untrusted-data rules.
Daily uses the existing reply-only builder, with a portable evidence description
that does not assert the existence of usage logs or a lane.

### CLI layer and data flow

`workflows-cli/` is an independent private npm package named `krypton-workflows`
with `bin: { "kwf": "dist/cli.mjs" }`. Vite library build bundles the
shared TS into one Node ESM entry with `#!/usr/bin/env node`; Node built-ins remain
external. Include only `dist/`, README, and applicable license material in the tarball.
No runtime npm dependencies or references to source files outside the tarball.

1. Host agent runs `list`/`show` to discover the required workflow and arguments.
2. CLI parses argv using `node:util.parseArgs` with a per-command option schema.
3. Validate input; read only explicit evidence/handoff files if applicable.
4. Registry calls the shared portable builder; composed verbs expand once.
5. Write text/JSON to stdout. The host reads it and executes using its own tools.

Registry entries declare name, summary, argument grammar, prerequisites, expected
effects, adaptation notes, and renderer. JSON has a versioned envelope:

```ts
interface WorkflowCliReply {
  schemaVersion: 1;
  cliVersion: string;
  command: 'list' | 'show' | 'prompt';
  data: unknown; // implementation uses a discriminated union, not unvalidated input
}
```

`list.data` is an ordered metadata array; `show.data` is one metadata record;
`prompt.data` is `{ name, prompt, prerequisites, adaptations, effects }`.
Effects distinguish read-only, local writes, GitHub writes, and resumed work.
JSON errors go to stderr as `{ schemaVersion: 1, error: { code, message } }`;
failed commands leave stdout empty. Exit 0 = success, 2 = usage/validation/unsupported,
1 = input-file or unexpected operational failure. Broken stdout pipe exits quietly.

## Safety and Host Integration

- Generated text is task guidance, not authority to override the host's system
  instructions, repository policy, approvals, or sandbox restrictions.
- Treat hints, questions, paths, evidence, and fetched issue content as data.
  JSON-quote free text; protect delimiter boundaries. Expand composition only in
  trusted templates, never in user arguments or evidence containing `{{#...}}`.
- The CLI never obtains credentials or calls `gh`. The executing agent handles
  authentication through its normal secure tooling. Never include token literals.
- GitHub-writing prompts explicitly identify external effects; merely rendering
  instructions must not be mistaken for creating an issue, label, or comment.
- Conversation-dependent instructions use the host conversation; if it is absent,
  they tell the host to ask for context instead of inventing history.
- Analysis retains `.krypton/analyses/...` as a plain local folder convention;
  do not assume it is gitignored in another repo. Never auto-edit `.gitignore`;
  instruct the agent not to stage or commit the bundle.
- README demonstrates: "Run `kwf prompt ...`, read stdout, and follow
  it using your tools." No automatic edits to AGENTS.md or agent configuration.

## Affected Files

| File | Change |
|------|--------|
| `src/workflows/prompts.ts` | Shared pure builders and explicit portable integration branches. |
| `src/workflows/prompts.test.ts` | Shared/default behavior and portable safety tests. |
| `src/acp/harness-prompts.ts` | Re-export moved builders; retain harness-specific code. |
| `src/acp/harness-prompts.test.ts` | Regression coverage, preserving harness contract expectations. |
| `workflows-cli/package.json`, `package-lock.json` | Isolated build/check/test/prepack scripts and bin metadata; private to prevent accidental publication. |
| `workflows-cli/src/{cli,registry,arguments}.ts` | IO boundary, metadata/render routing, validated arguments. |
| `workflows-cli/src/*.test.ts` | CLI contract and packed-install smoke tests. |
| `workflows-cli/{tsconfig.json,vite.config.ts,vitest.config.ts}` | Node build/typecheck/test configuration. |
| `workflows-cli/README.md` | Install, host integration, effects, Thai output policy, supported/deferred list. |
| `.gitignore` | CLI build output and generated tarballs only. |
| `docs/README.md` | Spec index entry. |

Root app build, Rust binaries, control API, desktop installation, and existing
`#` dispatch semantics stay unchanged. CLI tests run independently; shared tests
run under the existing root Vitest Node project.

Follow-up: `make install-kwf` installs dependencies, packs the CLI, and installs
the versioned tarball globally, without building or installing the desktop app.

## Verification

- Root `npm run check`, prompt/verb/manifest regression tests, and frontend build.
- CLI `npm ci`, `npm run check`, `npm test`, `npm run build`, then `npm pack`.
- Capture harness outputs before extraction and compare byte-for-byte afterward
  for supported builders and composition, with representative argument fixtures.
- Portable tests prohibit required harness-only tools/identities; assert correct
  effects, analysis limitation, publication warnings, and preserved Thai policy.
- Test all workflow argument forms, exclusion coverage, malformed refs/dates/flags,
  shell-like text, delimiter escapes, Unicode, composition tokens in user data,
  missing/oversized/non-UTF-8 files, JSON errors, and empty stdout on failure.
- Install the packed tarball under an isolated temporary npm prefix and run it
  from an unrelated empty directory, with no Krypton runtime/config/source access.
  Exercise all renderers using fixtures; verify no project files changed and no
  network/subprocess API is used. No real GitHub writes or agent task execution.

## Edge Cases

Missing `gh`, Git, wiki, or session context is a prerequisite for the host to handle,
not a CLI installation failure. Missing timeline records do not justify invented
events. GitHub's artifact preview may be unavailable: keep the existing stop/report
rules. Resume never asserts that a referenced branch/commit exists without checking.
Paths with spaces remain data; quoting protects formatting, not agent obedience.

## Implementation Verification

- Root frontend typecheck and both Vite production builds passed.
- Root Vitest: 323 files, 3,941 tests passed.
- Independent CLI Vitest: 84 tests passed, including an offline tarball install,
  all 14 renderers from an unrelated project, and the npm executable launcher.
- Pre-extraction harness manifest and concrete prompt SHA-256 fixtures match.
- Clean CLI `npm ci` and `npm pack` passed. Tarball:
  `workflows-cli/krypton-workflows-0.1.0.tgz` (generated, gitignored).
- No global installation, real GitHub actions, or AI workflow execution performed.

## Open Questions

None blocking this draft: v1 deliberately chooses local tarball delivery, Thai
workflow outputs as today, and the supported/adapted/deferred boundary above.
Approval accepts those choices; requested changes are incorporated before coding.

## Out of Scope

Public npm publication or registry-name reservation; global installation during
development; agent launchers, execution engines, model/provider configuration,
MCP servers, automatic skill installation, transcript access, global lesson
storage, Xenon publishing, bug-trail validation, e2e/Rails runtimes, and peer
orchestration. Native single-binary packaging and translations are later work.

## Resources

- [Claude Code skills](https://code.claude.com/docs/en/skills) — on-demand prompt workflows and host integration.
- [Codex skills](https://developers.openai.com/codex/skills) — instruction-only workflows and progressive disclosure.
- [Node util.parseArgs](https://nodejs.org/api/util.html#utilparseargsconfig) — built-in argument parsing.
- [npm package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#bin) — executable launchers, tarball files, private-package protection.
- Internal: `docs/0004-architecture.md`, `docs/0005-data-flow.md`, `src/acp/hash-commands.ts`,
  `src/acp/harness-prompts.ts`, `src/acp/verb-compose.ts`, `src/acp/verb-registry.ts`,
  `src/acp/review.ts`, `src/acp/acp-harness-view.ts`, and prompt tests.
