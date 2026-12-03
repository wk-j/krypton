# Makefile Attestation — Implementation Spec

> Status: Implemented
> Date: 2026-12-02
> Milestone: Distribution — executable local build/install contracts

## Problem

The first `makefile` blueprint passed one dry run and five source reviews. That establishes neither correct installation nor usable artifacts. Its assertions mostly describe the current implementation, so a broken implementation can satisfy them.

The replacement must detect missing outputs, damaged upgrades, wrong output directories, over-broad deletion, ignored failures, and unusable packaged entry points. It must not change acceptance criteria to match existing recipes.

## Research

### Repository evidence

- `Makefile:5-17` resolves Cargo output through metadata, but the previous dry run supplies `TARGET_DIR` and `KWF_VERSION` itself. That bypasses both actual discovery paths. A Make command-line `TARGET_DIR` override is not the same as Cargo's `CARGO_TARGET_DIR`.
- `Makefile:53-63` installs three outputs after building the app and extension. At lines 55-56 it removes the installed app before copying the replacement. **Static risk, not reproduced:** a missing replacement bundle after an otherwise successful prerequisite can destroy the previous installation. A useful check must seed an existing installation and assert its state after failure.
- `Makefile:27-29,69-80` deletes files. Reading the globs does not establish confinement: seed matching artifacts, unrelated files and sibling directories, execute the recipes inside owned temporary directories, and inspect the resulting filesystem.
- `src-tauri/tauri.conf.json:9-10` runs staging before both development and production frontend commands. `scripts/stage-remote-runtime.sh:24-48` requires matching app/runtime versions and stages both `krypton-remote` and `kryptonctl`.
- `src-tauri/tauri.conf.json:42-45` includes `remote-binaries/**/*`. `src-tauri/src/remote_harness.rs:876-884` and `src-tauri/src/acp.rs:211-225` consume the helpers from that resource tree. Checking only the standalone release binaries misses broken packaged resources.
- `src-tauri/src/bin/kryptonctl.rs:15-27` rejects an invocation without `acp` before reading runtime credentials. It does not implement a successful `--help` command. `src-tauri/src/bin/krypton-bridge.rs:18-35,64-90` implements a framed JSON protocol, not a conventional CLI. A smoke check must assert their actual public protocols rather than invent `--version` support.
- `workflows-cli/package.json:11-22` exposes `dist/cli.mjs` and builds it during `prepack`. `workflows-cli/src/cli.ts:39-54,92` supplies `--version` and `list --json`. A correctly named tarball with an absent entry point is not installable proof.
- `extension/popup.js:126-139` injects `dist/content.bundle.js` and awaits `globalThis.__kryptonExtract()`. The useful output is extracted article content, not a filename or JavaScript syntax check.
- Consumer-driven correction during implementation: the popup consumes `ex.title` separately from `ex.markdown`. The extraction check therefore requires the returned title and article paragraphs, not a duplicated Markdown title heading that Defuddle may legitimately remove.
- `scripts/verify-release.py:42-67,110-132` already verifies source versions and release asset inventories/checksums. Reuse it where relevant; do not recreate a release verifier. The release workflow runs Tauri directly (`.github/workflows/release.yml:127`), so its success does not exercise `make install` or `make install-kwf`.

### External constraints

- GNU Make `-n` is not a sandbox: recursive Make/`+` recipes and makefile-remaking recipes can still execute. `$(shell ...)` is evaluated during expansion. Real execution needs isolation independent of `-n`.
- Make normally stops a failed recipe and dependent targets. Verify effects after injected failures rather than matching the text or order of successful command lines.
- Cargo configuration lookup depends on the invocation directory, not just `--manifest-path`. Explicit build targets add a target-triple component to output paths. Metadata's `target_directory` alone is not proof that `<directory>/release` is the correct artifact location for every configuration.
- Release-dependent Make targets require Python 3.11+ and reject explicit `build.target` / `CARGO_BUILD_TARGET` before invoking producers or touching installed files. This deliberately uses the fail-closed option above; explicit-target builds are not supported by these recipes. Target-directory overrides remain supported.
- `npm pack` runs lifecycle hooks, including `prepack`; a dry run is not evidence of usable package contents. npm's global `prefix` can redirect installation and executable links into a temporary directory.

## Solution

Replace prose-only blockers with executable, outcome-based checks. Separate **recipe behavior** from **real artifact smoke checks**, but require both stages for the complete `makefile` gate. Every blocker has a command, `requireExec: true`, a structured report, and recorded inputs. Source review supplies context, never a substitute pass.

Do not run a production build inside a seconds-long verifier. Consume outputs from one explicit trusted build job or a supplied local build. If those outputs are missing or cannot be tied to the source snapshot, artifact checks stay blocked; sandbox success cannot waive them.

## Prior Art

| Source | Adopted practice | Deliberate boundary |
|---|---|---|
| Existing release verifier | Exact inventory, version agreement, nonempty outputs, checksums | Does not prove the Make install lifecycle or executable usability |
| GNU Make failure model | Execute recipes, observe exit status and dependent effects | Logs alone are not an acceptance oracle |
| npm packaging/install lifecycle | Install a real tarball into an isolated prefix and invoke its exposed bin | No developer-wide global installation |

This is build verification, not a new application UI; terminal-emulator UX comparisons are not applicable.

## Check Definitions

All filesystem assertions compare contents/hashes, modes, and relevant symlink targets; do not assert incidental timestamps or output wording. Each check reports individual positive and negative cases.

| Key | Execution and inputs | Required observable result |
|---|---|---|
| `cargo-paths` | Use a dependency-free temporary Cargo crate with real Cargo metadata and a tiny real binary build; exercise default output, `CARGO_TARGET_DIR`, root `.cargo/config.toml`, conflicting environment/config, and a path containing spaces. Then execute the unmodified Makefile against fixture producers using the corresponding metadata result, without overriding `TARGET_DIR`. Include an explicitly configured native target. | Cargo's actual binary output location and the Make install source agree. Explicit target configuration must resolve correctly or fail clearly before mutation; silently selecting stale host output fails. Missing/invalid metadata fails release-dependent targets without deleting installed files. Targets not needing release output remain usable. |
| `install-roundtrip` | Execute `make install` in an owned temporary project with fixture builders and real `cp`, `install`, `mkdir`, and `rm`. Use distinct app/CLI bytes, nested resources, destinations containing spaces, and a pre-existing installation. | App tree and both CLI hashes match the new inputs; CLIs are executable with mode 755; old app-only files disappear; unrelated files survive. A second install succeeds and produces the same installed content. |
| `install-failures` | Seed a complete old installation. Inject app-build failure, extension-build failure, and success-with-missing replacement app or either CLI; separately make a copy/install operation fail inside the sandbox. | Nonzero exit; no success claim for failed operations. Failed prerequisites and missing required inputs leave the previous installation unchanged. A mid-copy failure must stop subsequent install steps; full rollback on arbitrary I/O failure is not claimed. |
| `deletion-boundaries` | Seed stale Krypton/rw DMGs, other DMGs, neighboring bundles, unrelated CLI files, frontend dist and tiny Cargo output. Execute build cleanup, uninstall twice, and clean twice with isolated paths. | Only documented stale DMGs are removed by build cleanup; only the app and its two CLIs are removed by uninstall; clean removes Cargo-managed output and frontend dist, not source, lockfiles, node_modules, unrelated installed files, or neighboring target directories. Repeated cleanup succeeds. |
| `parallel-and-phony` | Execute installs with `make -j4` using barrier-controlled fixture builders; create existing paths named after public targets (a directory for the extension project, ordinary files otherwise). | Installation cannot consume incomplete producer outputs. New app/resources/CLIs match the completed producers; no mixed generation. Existing target paths cannot suppress the requested behavior. Do not require a total command order when producers may run concurrently. |
| `failure-propagation` | Inject a nonzero exit at each externally invoked producer boundary across dev/build/extension/remote-runtime/install-kwf, including npm ci, pack and global install. Observe filesystem snapshots plus invocation events. | Make returns nonzero; downstream consumers of the failed producer do not execute and old installed outputs are not overwritten. Remote-runtime success requires its intended executable at the expected output path, not just an echo. Unknown fixture commands fail closed. |
| `native-artifacts` | Consume a real app bundle plus standalone kryptonctl/krypton-bridge and staged remote helpers from the producing build. Install copies into an owned destination, with builders disabled and their existing outputs explicitly retained by the harness. | Validate Info.plist executable/version, expected architecture, executable bits, and nonempty resource helpers at the exact consumer paths. Run installed kryptonctl with no arguments: exit 1 and a usage diagnostic, without reading credentials. Send the installed bridge one native-endian length-prefixed `{"cmd":"attest-unknown"}` request: decode exactly one complete JSON reply with `error=unknown_cmd` and matching detail, then exit. A crash, loader failure, timeout, wrong framing or trailing stdout fails. Verify app signature under the build's declared local/public signing policy; do not demand notarization for local developer builds. |
| `workflow-package` | Consume the real tarball produced with its normal prepack lifecycle. Install using real npm into a private prefix/cache, with network disabled and a clean working directory outside the checkout. | Installed kwf `--version` equals the package version. `kwf list --json` returns schemaVersion 1, matching cliVersion, command=list, and metadata for a documented workflow; `kwf show` for that workflow succeeds. No source checkout or undeclared runtime dependencies are needed. No app build or real global prefix is touched. |
| `extension-artifact` | Load the actual generated content.bundle.js into a disposable browser page containing a fixed, substantial article with known title and distinctive paragraphs. Await the same extraction function the popup uses. Block external network. | Returned title matches the article and markdown contains its distinctive paragraphs, not just navigation or URL fallback. The generated bundle works without npm imports at runtime. Missing bundle, missing global, null result, unexpected external dependency or timeout fails. This does not claim browser-extension registration or native-host authorization works. |

The install recipe preflights all three replacement inputs and copies the app into a temporary directory beside its destination before removing the old app. A missing input or failed staging copy therefore retains the old installation; arbitrary later I/O failures still do not promise full rollback.


## Isolation and Evidence

- Implement the runner in Python 3.11+ using the standard library, consistent with `scripts/verify-release.py`. Recipe, artifact and shared-runtime modules separate the three evidence responsibilities without introducing a framework. Reuse an executable browser automation bridge for the extension check; no new browser framework is required. No browser available means blocked, not a synthetic pass.
- Copy the current Makefile byte-for-byte into a fresh temporary project per case. Set isolated HOME, Cargo home, npm prefix/cache and environment; remove inherited MAKEFLAGS, MAKEOVERRIDES and build-target overrides except those deliberately under test.
- Fixture builders may stand in for expensive Cargo/Tauri/npm producers only in the recipe-behavior stage. They create distinct input artifacts, record arguments/effects, and can fail on demand. Use real filesystem tools. These cases do not prove compilation, bundling, signing, extraction, or package usability.
- A temporary directory alone is not a security sandbox. Run destructive recipe cases in an OS-enforced isolated worker/VM or container with only its owned temporary project writable; no host checkout, home, Applications, or installation directories writable. On systems without that boundary, block those cases. Artifact smoke on macOS uses a disposable account/worker and launches only the bounded CLI/protocol operations, not the GUI app.
- Validate every deletion destination and its resolved parent remains inside the owned workspace before execution; include outside-directory sentinels in the isolated worker. Do not rely on PATH shims as the sole protection against a changed Makefile.
- Each case has a short deadline and kills its own process group on timeout. Parallel cases use explicit barriers rather than sleeps. Recipe checks perform no network or full repository compilation.
- Write JUnit reports per check, recording case name, actual result, expected result, exit codes and diagnostics. The runner fails if no cases execute, if any assertion fails, or if a required input is missing. Attest uses `junit` reports and the `tests-pass` assertion preset; never replace a failed command with `attest pass`.
- Attach artifact inventory/hashes, executable modes, before/after snapshots, command logs, and browser extraction result for their owning checks. Redact secrets; protocol smoke must never request real control credentials.
- Record the source snapshot fingerprint (including dirty inputs), Make/Cargo/Node/npm versions and effective build environment. The trusted build producer supplies its source fingerprint, build command/log reference and artifact hashes; consumers verify fingerprint equality and hashes before use. A local filesystem timestamp or a self-labelled filename is insufficient provenance.

## Commands and Blueprint Migration

The runner interface is `python3 scripts/verify-makefile.py <check-key> --report <junit-path>`. Real-artifact checks additionally require `--artifacts <manifest-path>` (or `KRYPTON_ATTEST_ARTIFACTS`, default `.attest/artifacts.json`); browser connection configuration is supplied only for `extension-artifact`.

The artifact manifest records the producer/source fingerprint, host/target, signing policy, build log reference and paths/hashes of the app tree, both standalone CLIs, staged helpers, workflow tarball and extension bundle. It is an input inventory, not evidence that its own claims are true; the producing job and consumers provide that evidence.

Manifest schema version 1 uses these exact fields:

| Field | Required value |
|---|---|
| `schemaVersion` | `1` |
| `sourceFingerprint` | Current `source_fingerprint()` result; obtain with the runner's `fingerprint` command |
| `version`, `target` | Produced package version and Rust target triple |
| `signingPolicy` | `local` or `public` |
| `producer.command` | Actual producing command, not an invented reproduction command |
| `producer.log` | Object with `path` and `sha256` for the nonempty producing log |
| `producer.environment` | Nonempty object recording producing toolchain/build environment, without secrets |
| `artifacts` | Map of inventory keys to objects with `path` and `sha256`; relative paths resolve against the manifest |

Inventory keys are `app`, `kryptonctl`, `krypton-bridge`, `staged-kryptonctl`, `staged-krypton-remote`, `workflow-tarball` and `extension-bundle`. Each check requires only its own inventory entries. Hash app directories with the runner's `fingerprint --asset <path>` command; it includes modes and symlink targets. External artifact symlinks are rejected.

The browser bridge defaults to an executable `mcp__browse_execute` on PATH. Set `KRYPTON_BROWSER_COMMAND` to a JSON argv array for another executable bridge accepting browse execute JSON on stdin via a trailing `-` argument. Tool names embedded only in an assistant's shell are not ordinary executables and do not satisfy this prerequisite.

Replace `.attest/makefile.json` with these nine blockers and explicit report paths. Watch the runner, Makefile, staging script, relevant source/build inputs, manifests, lockfiles and repository Cargo configuration. Artifact checks also fingerprint the supplied artifacts and effective environment at execution; file-glob staleness alone cannot detect changed external inputs.

Publish as the next blueprint revision and create a new run after implementation approval. Do not relabel or reuse the previous 6/6 result: it remains a record of the original dry-run/source-review scope. For recipe-only work, start a clearly titled ad hoc run containing only recipe checks; it is not the complete makefile gate.

## Affected Files

| File | Implementation responsibility |
|---|---|
| `scripts/verify-makefile.py` | Bounded recipe and artifact verifier, JUnit output, owned fixtures |
| `scripts/makefile_verifier.py` | Shared isolation, source/artifact fingerprints, JUnit and evidence serialization |
| `scripts/makefile_recipes.py` | Six isolated recipe-behavior checks and fail-closed producer fixtures |
| `scripts/makefile_artifacts.py` | Three real-artifact smoke checks |
| `scripts/test-*makefile*.py` | Focused negative controls for the verifier and both check modules |
| `.attest/makefile.json` | Replace the six old checks with executable outcome checks |
| `attest.yaml` | Document prerequisites and separate recipe-only from complete gate execution |
| `docs/0408-makefile-attestation.md` | Maintain status and evidence boundaries |

Do not fix Makefile behavior while defining its checks. Report failures against the new requirements first; fixes are a separate implementation decision, not weakened assertions.

## Acceptance and Limits

- Every proposed check maps to a practical failure: wrong artifact selection, broken/partial upgrade, collateral deletion, failure masking, stale parallel output, unusable package, missing bundled helper, or failed extraction.
- Validate the verifier with negative controls: wrong bytes/mode, missing helper or entry point, failed producer, over-broad deletion, suppressed exit status and a broken extraction bundle must fail their owning checks. These are isolated fixture mutations, not edits to the real repository.
- Run the bounded checks through Attest and inspect report/assertion results. Missing artifacts, isolation or browser capability must not result in a green complete gate.
- Public-release signing/notarization, DMG mounting and launching the full GUI remain in the release/GUI acceptance workflow. Native-host registration and authenticated controller connectivity are not implied by a bridge protocol smoke pass.
- The original 6/6 run remains evidence only for its original scope. The approved implementation publishes a new blueprint revision and produces a separate outcome-verification run; a failing Makefile contract is not a reason to weaken a check.

Run the verifier's focused negative controls directly (the existing hyphenated script naming convention is not compatible with unittest module discovery):

```sh
python3 scripts/test-verify-makefile.py
python3 scripts/test-makefile-recipes.py
python3 scripts/test-makefile-cargo.py
python3 scripts/test-makefile-artifacts.py
```

This is separate from executing the nine checks against the current Makefile: verifier tests can pass while that Makefile's outcome gate correctly fails.

## Open Questions

None. Conservative choice: retain fixture-only and artifact evidence boundaries, require unavailable capabilities as blockers, and never broaden a fast verifier into an implicit production rebuild.

## Resources

- [GNU Make: Instead of Executing Recipes](https://www.gnu.org/software/make/manual/html_node/Instead-of-Execution.html) — dry-run exceptions.
- [GNU Make: Errors in Recipes](https://www.gnu.org/software/make/manual/html_node/Errors.html) — failure and dependency behavior.
- [Cargo: metadata](https://doc.rust-lang.org/cargo/commands/cargo-metadata.html) — output discovery contract.
- [Cargo: Build Cache](https://doc.rust-lang.org/cargo/reference/build-cache.html) — output-directory and target-triple layout.
- [Cargo: Configuration](https://doc.rust-lang.org/cargo/reference/config.html) — invocation-directory lookup and environment precedence.
- [npm: Scripts](https://docs.npmjs.com/cli/v11/using-npm/scripts/) — pack/prepack lifecycle.
- [npm: pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/) — tarball production and naming.
- [npm: Folders](https://docs.npmjs.com/cli/v11/configuring-npm/folders/) — isolated global prefix and executable links.
- [Tauri: Embedding Additional Files](https://v2.tauri.app/develop/resources/) — resource-path preservation and actual bundle consumers.
