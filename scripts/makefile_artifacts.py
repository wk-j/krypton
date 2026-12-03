"""Real-artifact checks for the Makefile gate (Python 3.11+, stdlib only).

The browser relay must be an OS executable. If it is only an embedded tool,
set KRYPTON_BROWSER_COMMAND to a JSON argv array for an executable bridge that
accepts the browse execute CLI's stdin JSON protocol, for example
'["/path/to/browse-execute"]'. No browser or isolation capability means blocked.
"""

from __future__ import annotations

import html
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import shutil
import stat
import struct
import tarfile
from typing import Any

from makefile_verifier import Blocked, Context, ensure, file_digest, snapshot, validate_artifacts


NATIVE_KEYS = ["app", "kryptonctl", "krypton-bridge", "staged-kryptonctl", "staged-krypton-remote"]
WORKFLOW = "analyze-github-issue"
ARTICLE_TITLE = "The Violet Observatory and Its Clockwork Garden"
ARTICLE_PARAGRAPHS = (
    "At the violet observatory, astronomer Mira recorded seven copper swallows crossing the winter sky. "
    "Each bird carried a tiny mechanical clock whose chime marked a different constellation. "
    "The garden below was quiet, but the brass instruments preserved every observation in a bound ledger.",
    "The clockwork garden's rarest flower opened only when the northern telescope pointed toward Saturn. "
    "Its petals reflected an unmistakable turquoise spiral, a pattern the researchers called the lantern signature. "
    "Visitors learned to distinguish this patient experiment from the decorative clocks beside the entrance.",
    "Before sunrise, the team compared the lantern signature with forty years of handwritten measurements. "
    "They discovered that the copper swallows returned precisely when the old pendulum completed its longest cycle. "
    "Their final report described the experiment in plain language so the next observatory could repeat it.",
    "Mira stored the original notebooks in a cedar cabinet and left a clear account of the telescope settings. "
    "Future gardeners would need these details to separate a genuine observation from an attractive story. "
    "The violet observatory remained a place where careful records mattered more than hurried conclusions.",
)
BROWSER_MARKER = "KRYPTON_ARTIFACT_RESULT:"


def require_executable(path: Path, *, mode: int | None = None) -> None:
    ensure(path.is_file() and path.stat().st_size > 0, f"missing or empty executable: {path}")
    actual = stat.S_IMODE(path.stat().st_mode)
    ensure(actual & 0o111 != 0, f"not executable: {path} (mode {actual:o})")
    if mode is not None:
        ensure(actual == mode, f"wrong mode for {path}: {actual:o}, expected {mode:o}")


def validate_native_layout(app: Path, paths: dict[str, Path], version: str, target: str) -> list[Path]:
    """Validate semantic bundle layout before attempting any native execution."""
    ensure(target in ("aarch64-apple-darwin", "x86_64-apple-darwin"),
           f"unsupported macOS artifact target: {target}")
    plist_path = app / "Contents/Info.plist"
    ensure(plist_path.is_file(), "app is missing Contents/Info.plist")
    try:
        info = plistlib.loads(plist_path.read_bytes())
    except (ValueError, plistlib.InvalidFileException) as exc:
        raise AssertionError(f"invalid app Info.plist: {exc}") from exc
    ensure(isinstance(info, dict), "Info.plist must contain a dictionary")
    name = info.get("CFBundleExecutable")
    ensure(isinstance(name, str) and name not in ("", ".", "..") and "/" not in name,
           "invalid CFBundleExecutable")
    ensure(info.get("CFBundleShortVersionString") == version, "app version disagrees with manifest")
    ensure(isinstance(info.get("CFBundleVersion"), str) and bool(info["CFBundleVersion"]),
           "app CFBundleVersion is missing")
    executable = app / "Contents/MacOS" / name
    require_executable(executable)
    binaries = [executable]
    for key in ("kryptonctl", "krypton-bridge"):
        require_executable(paths[key])
        binaries.append(paths[key])
    for name in ("kryptonctl", "krypton-remote"):
        staged = paths[f"staged-{name}"]
        bundled = app / "Contents/Resources/remote-binaries" / target / name
        require_executable(staged, mode=0o755)
        require_executable(bundled, mode=0o755)
        ensure(file_digest(bundled) == file_digest(staged), f"packaged {name} differs from staged helper")
        binaries.append(bundled)
    return binaries


def validate_ctl_reply(returncode: int, stdout: bytes, stderr: bytes) -> None:
    ensure(returncode == 1, f"kryptonctl no-args exit {returncode}, expected 1")
    ensure(not stdout, "kryptonctl no-args unexpectedly wrote stdout")
    text = stderr.decode("utf-8", errors="replace").lower()
    ensure("kryptonctl" in text and "usage:" in text and "acp" in text,
           "kryptonctl no-args did not return its usage diagnostic")
    ensure("descriptor" not in text and "credential" not in text,
           "kryptonctl no-args attempted credential discovery")


def validate_bridge_reply(returncode: int, stdout: bytes) -> dict[str, Any]:
    ensure(returncode == 0, f"bridge exited {returncode}, expected 0")
    ensure(len(stdout) >= 4, "bridge reply is missing its native-endian frame header")
    size = struct.unpack("=I", stdout[:4])[0]
    ensure(0 < size <= 1024 * 1024, "bridge reply frame length is invalid")
    ensure(len(stdout) == size + 4, "bridge reply is truncated or contains trailing stdout")
    try:
        reply = json.loads(stdout[4:])
    except (ValueError, UnicodeDecodeError) as exc:
        raise AssertionError(f"bridge reply is not UTF-8 JSON: {exc}") from exc
    ensure(isinstance(reply, dict) and reply.get("error") == "unknown_cmd"
           and reply.get("detail") == "attest-unknown", "bridge unknown-command response is incorrect")
    return reply


def validate_signature_policy(policy: str, details: str) -> None:
    ensure(policy in ("local", "public"), "unknown signing policy")
    if policy == "public":
        ensure("Signature=adhoc" not in details and any(
            line.startswith("Authority=Developer ID Application: ") and bool(line.partition(": ")[2].strip())
            for line in details.splitlines()),
            "public signing policy requires a Developer ID Application identity, not ad-hoc signing")
        teams = [line.partition("=")[2].strip() for line in details.splitlines()
                 if line.startswith("TeamIdentifier=")]
        ensure(len(teams) == 1 and teams[0] not in ("", "not set"),
               "public signing policy requires a TeamIdentifier")


def validate_package_source_version(path: Path, version: str) -> None:
    try:
        package = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise AssertionError(f"cannot read source package version in {path}: {exc}") from exc
    ensure(isinstance(package, dict) and package.get("version") == version,
           f"artifact version disagrees with source package {path}")


def _native_source_versions(root: Path, version: str) -> None:
    spec = importlib.util.spec_from_file_location("makefile_release_versions", Path(__file__).with_name("verify-release.py"))
    ensure(spec is not None and spec.loader is not None, "release verifier is unavailable")
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    try:
        release.verify_version(root, f"v{version}")
    except release.ReleaseVerificationError as exc:
        raise AssertionError(f"native artifact/source version mismatch: {exc}") from exc


def _tool(name: str) -> str:
    path = shutil.which(name)
    if path is None:
        raise Blocked(f"required executable is unavailable: {name}")
    return path


def _require(state: dict, key: str):
    if key not in state:
        raise Blocked(f"prerequisite case did not establish {key}")
    return state[key]


def _success(result, label: str) -> None:
    ensure(result.returncode == 0,
           f"{label} exited {result.returncode}: {result.stderr.decode('utf-8', errors='replace')}")


def native_artifacts(ctx: Context) -> None:
    state: dict[str, Any] = {}

    def install() -> None:
        manifest, paths = validate_artifacts(ctx, NATIVE_KEYS)
        _native_source_versions(ctx.root, manifest["version"])
        validate_native_layout(paths["app"], paths, manifest["version"], manifest["target"])
        if platform.system() != "Darwin":
            raise Blocked("native app install/signature smoke requires an isolated macOS worker")
        _tool("make")
        project = ctx.work / "native-artifacts"
        project.mkdir()
        shutil.copy2(ctx.root / "Makefile", project / "Makefile")
        (project / "scripts").mkdir()
        shutil.copy2(ctx.root / "scripts/makefile_cargo.py", project / "scripts/makefile_cargo.py")
        release = project / "target/release"
        (release / "bundle/macos").mkdir(parents=True)
        shutil.copytree(paths["app"], release / "bundle/macos/Krypton.app", symlinks=True)
        for name in ("kryptonctl", "krypton-bridge"):
            shutil.copy2(paths[name], release / name)
        destination = project / "Installed Applications"
        destination.mkdir()
        cli = project / "Installed CLI"
        env = ctx.environment(project)
        result = ctx.run([_tool("make"), "--no-print-directory", "-o", "build", "-o", "extension",
                          "install", f"TARGET_DIR={project / 'target'}", f"INSTALL_DIR={destination}",
                          f"CLI_INSTALL_DIR={cli}"], cwd=project, env=env)
        _success(result, "make install with retained real outputs")
        app = destination / "Krypton.app"
        ensure(snapshot(app) == snapshot(paths["app"]), "installed app tree differs from producer output")
        installed = dict(paths)
        installed["app"] = app
        for name in ("kryptonctl", "krypton-bridge"):
            installed[name] = cli / name
            require_executable(installed[name], mode=0o755)
            ensure(file_digest(installed[name]) == file_digest(paths[name]), f"installed {name} hash mismatch")
        binaries = validate_native_layout(app, installed, manifest["version"], manifest["target"])
        ctx.note("native-installed-inventory", {str(path.relative_to(project)): snapshot(path) for path in binaries})
        ctx.note("native-installed-app", snapshot(app))
        state.update(manifest=manifest, project=project, env=env, installed=installed, binaries=binaries)

    def signatures_and_architecture() -> None:
        manifest = _require(state, "manifest")
        target = manifest["target"]
        expected = {"aarch64-apple-darwin": "arm64", "x86_64-apple-darwin": "x86_64"}.get(target)
        ensure(expected is not None, f"unsupported macOS artifact target: {target}")
        machine = {"aarch64": "arm64", "AMD64": "x86_64"}.get(platform.machine(), platform.machine())
        if machine != expected:
            raise Blocked(f"artifact target {target} cannot be smoked on host architecture {machine}")
        lipo = _tool("lipo")
        codesign = _tool("codesign")
        for binary in state["binaries"]:
            result = ctx.run([lipo, "-archs", str(binary)], cwd=state["project"], env=state["env"])
            _success(result, f"architecture inspection of {binary.name}")
            ensure(expected in result.stdout.decode().split(), f"wrong architecture for {binary}")
        app = state["installed"]["app"]
        result = ctx.run([codesign, "--verify", "--deep", "--strict", "--verbose=2", str(app)],
                         cwd=state["project"], env=state["env"])
        _success(result, "app signature verification")
        details = ctx.run([codesign, "--display", "--verbose=4", str(app)],
                          cwd=state["project"], env=state["env"])
        _success(details, "app signature inspection")
        text = (details.stdout + details.stderr).decode("utf-8", errors="replace")
        validate_signature_policy(manifest["signingPolicy"], text)
        ctx.note("native-signature", {"policy": manifest["signingPolicy"], "details": text})
        # A descriptor FIFO makes an accidental credential read hang and fail the bounded smoke.
        descriptor = Path(state["env"]["HOME"]) / ".config/krypton/runtime/controller.json"
        descriptor.parent.mkdir(parents=True, exist_ok=True)
        os.mkfifo(descriptor, 0o600)
        state["ready"] = True

    def controller() -> None:
        _require(state, "ready")
        result = ctx.run([str(state["installed"]["kryptonctl"])], cwd=state["project"], env=state["env"], timeout=5)
        validate_ctl_reply(result.returncode, result.stdout, result.stderr)

    def bridge() -> None:
        _require(state, "ready")
        body = b'{"cmd":"attest-unknown"}'
        result = ctx.run([str(state["installed"]["krypton-bridge"])], cwd=state["project"],
                         env=state["env"], input=struct.pack("=I", len(body)) + body, timeout=5)
        reply = validate_bridge_reply(result.returncode, result.stdout)
        ctx.note("native-bridge-reply", reply)

    ctx.case("real-output-make-install-and-layout", install)
    ctx.case("installed-architecture-and-signing-policy", signatures_and_architecture)
    ctx.case("installed-controller-noargs-without-credentials", controller)
    ctx.case("installed-bridge-bounded-native-protocol", bridge)


def validate_workflow_tarball(path: Path, version: str) -> dict:
    try:
        with tarfile.open(path, "r:gz") as archive:
            members = archive.getmembers()
            names: dict[str, tarfile.TarInfo] = {}
            for member in members:
                parts = PurePosixPath(member.name)
                ensure(not parts.is_absolute() and ".." not in parts.parts, "unsafe package member path")
                key = str(parts)
                ensure(key not in names, f"duplicate package member: {key}")
                names[key] = member
            metadata = names.get("package/package.json")
            ensure(metadata is not None and metadata.isfile(), "tarball is missing package/package.json")
            stream = archive.extractfile(metadata)
            ensure(stream is not None, "package metadata cannot be read")
            with stream:
                package = json.load(stream)
            ensure(isinstance(package, dict) and package.get("name") == "krypton-workflows",
                   "unexpected workflow package name")
            ensure(package.get("version") == version, "workflow package version disagrees with manifest")
            bins = package.get("bin")
            ensure(isinstance(bins, dict), "workflow package has no bin mapping")
            entry = bins.get("kwf")
            ensure(isinstance(entry, str) and bool(entry), "workflow package is missing the kwf entrypoint")
            entrypath = PurePosixPath(entry)
            ensure(not entrypath.is_absolute() and ".." not in entrypath.parts, "unsafe kwf entrypoint")
            member = names.get(str(PurePosixPath("package") / entrypath))
            ensure(member is not None and member.isfile() and member.size > 0,
                   "workflow package kwf entrypoint is missing or empty")
            return package
    except (tarfile.TarError, ValueError, UnicodeDecodeError) as exc:
        raise AssertionError(f"invalid workflow tarball: {exc}") from exc


def parse_cli_json(output: str) -> Any:
    try:
        return json.loads(output)
    except ValueError as exc:
        raise AssertionError(f"installed kwf returned malformed JSON: {exc}") from exc


def validate_workflow_list(value: Any, version: str) -> dict:
    ensure(isinstance(value, dict) and value.get("schemaVersion") == 1,
           "kwf list schemaVersion must be 1")
    ensure(value.get("cliVersion") == version and value.get("command") == "list",
           "kwf list version/command mismatch")
    data = value.get("data")
    ensure(isinstance(data, list), "kwf list data is not an array")
    matches = [item for item in data if isinstance(item, dict) and item.get("name") == WORKFLOW]
    ensure(len(matches) == 1, f"kwf list must contain documented workflow {WORKFLOW} exactly once")
    metadata = matches[0]
    for field in ("prerequisites", "adaptations", "effects"):
        ensure(isinstance(metadata.get(field), list) and all(isinstance(item, str) for item in metadata[field]),
               f"workflow metadata {field} must be an array of strings")
    ensure(isinstance(metadata.get("summary"), str) and bool(metadata["summary"])
           and isinstance(metadata.get("args"), str), "workflow metadata summary/args are missing")
    return metadata


def workflow_package(ctx: Context) -> None:
    state: dict[str, Any] = {}

    def install() -> None:
        manifest, paths = validate_artifacts(ctx, ["workflow-tarball"])
        validate_package_source_version(ctx.root / "workflows-cli/package.json", manifest["version"])
        package = validate_workflow_tarball(paths["workflow-tarball"], manifest["version"])
        npm = _tool("npm")
        _tool("node")
        project = ctx.work / "workflow-package"
        project.mkdir()
        tarball = project / "workflow.tgz"
        shutil.copy2(paths["workflow-tarball"], tarball)
        env = ctx.environment(project)
        prefix, cache = project / "prefix", project / "cache"
        env.update(npm_config_offline="true", npm_config_audit="false", npm_config_fund="false",
                   npm_config_update_notifier="false", npm_config_prefix=str(prefix), npm_config_cache=str(cache),
                   NODE_PATH="", NODE_OPTIONS="")
        result = ctx.run([npm, "install", "--global", "--offline", "--no-audit", "--no-fund",
                          "--prefix", str(prefix), "--cache", str(cache), str(tarball)],
                         cwd=project, env=env, timeout=20)
        _success(result, "real offline npm install")
        executable = prefix / "bin/kwf"
        require_executable(executable)
        ensure(executable.resolve().is_relative_to(prefix.resolve()), "installed kwf escapes its private prefix")
        ctx.note("workflow-installed-inventory", snapshot(prefix))
        ctx.note("workflow-package-metadata", package)
        state.update(project=project, env=env, executable=executable, version=package["version"])

    def commands() -> None:
        executable = _require(state, "executable")
        cwd = state["project"] / "unrelated-working-directory"
        cwd.mkdir()
        ensure(not cwd.resolve().is_relative_to(ctx.root.resolve()), "workflow smoke must run outside checkout")
        def run(*args):
            result = ctx.run([str(executable), *args], cwd=cwd, env=state["env"], timeout=5)
            _success(result, "kwf " + " ".join(args))
            try:
                return result.stdout.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise AssertionError("installed kwf returned non-UTF-8 output") from exc
        ensure(run("--version").strip() == state["version"], "installed kwf version mismatch")
        listing = parse_cli_json(run("list", "--json"))
        metadata = validate_workflow_list(listing, state["version"])
        shown = parse_cli_json(run("show", WORKFLOW, "--json"))
        ensure(isinstance(shown, dict) and shown.get("schemaVersion") == 1
               and shown.get("cliVersion") == state["version"] and shown.get("command") == "show"
               and shown.get("data") == metadata, "installed kwf show did not return matching workflow metadata")
        ctx.note("workflow-list-and-show", {"list": listing, "show": shown})

    ctx.case("real-offline-private-prefix-install", install)
    ctx.case("installed-kwf-version-list-show-outside-checkout", commands)


def validate_extraction(result: Any) -> None:
    ensure(isinstance(result, dict), "extraction returned null or a non-object")
    ensure(result.get("title") == ARTICLE_TITLE, "extracted article title is incorrect")
    markdown = result.get("markdown")
    ensure(isinstance(markdown, str), "extracted markdown is not a string")
    for paragraph in ARTICLE_PARAGRAPHS:
        ensure(paragraph in markdown, "extracted markdown is missing a distinctive article paragraph")


def validate_browser_evidence(reply: dict) -> None:
    ensure(reply.get("status") == "completed", f"actual bundle extraction failed: {reply.get('detail')}")
    evidence = reply.get("evidence")
    ensure(isinstance(evidence, dict), "missing browser extraction evidence")
    ensure(evidence.get("title") == ARTICLE_TITLE, "browser article fixture was not loaded")
    ensure(evidence.get("violations") == [], "bundle attempted a CSP-blocked external dependency")
    validate_extraction(evidence.get("result"))


def _browser_command() -> list[str]:
    configured = os.environ.get("KRYPTON_BROWSER_COMMAND")
    if configured is None:
        return [_tool("mcp__browse_execute")]
    try:
        command = json.loads(configured)
    except ValueError as exc:
        raise AssertionError("KRYPTON_BROWSER_COMMAND must be a JSON argv array") from exc
    ensure(isinstance(command, list) and bool(command) and all(isinstance(arg, str) and arg for arg in command),
           "KRYPTON_BROWSER_COMMAND must be a nonempty JSON argv array")
    command[0] = _tool(command[0])
    return command


def _browser_result(stdout: bytes) -> dict:
    """Find our explicit result in raw or nested MCP text-content wrappers."""
    text = stdout.decode("utf-8", errors="replace")
    strings: list[str] = []
    def collect(value):
        if isinstance(value, str):
            strings.append(value)
        elif isinstance(value, dict):
            for child in value.values():
                collect(child)
        elif isinstance(value, list):
            for child in value:
                collect(child)
    try:
        collect(json.loads(text))
    except ValueError:
        strings.append(text)
    for candidate in strings:
        position = candidate.find(BROWSER_MARKER)
        if position >= 0:
            try:
                value, _ = json.JSONDecoder().raw_decode(candidate[position + len(BROWSER_MARKER):])
            except ValueError as exc:
                raise AssertionError("browser returned malformed extraction evidence") from exc
            ensure(isinstance(value, dict), "browser returned invalid extraction evidence")
            return value
    unavailable = ("no browser connected", "no connected browser", "no browser is connected",
                   "browser not connected", "relay not connected", "relay is not connected",
                   "not paired", "extension is not connected", "no browser available")
    if any(phrase in text.lower() for phrase in unavailable):
        raise Blocked("browser relay unavailable: " + text[:1000])
    raise AssertionError("browser bridge returned no extraction evidence: " + text[:1000])


def extension_artifact(ctx: Context) -> None:
    def extract() -> None:
        _, paths = validate_artifacts(ctx, ["extension-bundle"])
        try:
            bundle = paths["extension-bundle"].read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            raise AssertionError("extension bundle is not UTF-8 JavaScript") from exc
        ensure(bool(bundle.strip()), "extension bundle is empty")
        command = _browser_command()
        project = ctx.work / "extension-artifact"
        project.mkdir()
        article = "<!doctype html><html><head><meta charset='utf-8'>" + (
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
            "script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; img-src 'none'; "
            "style-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'\">"
        ) + f"<title>{html.escape(ARTICLE_TITLE)}</title></head><body>" + (
            "<nav>Unrelated navigation: home, subscriptions, weather</nav><main><article>"
            f"<h1>{html.escape(ARTICLE_TITLE)}</h1>"
        ) + "".join(f"<p>{html.escape(paragraph)}</p>" for paragraph in ARTICLE_PARAGRAPHS) + (
            "</article></main><footer>Unrelated newsletter and account links</footer></body></html>"
        )
        # This only creates and closes a new tab; it never borrows or navigates a user tab.
        code = "const INPUT = " + json.dumps({
            "article": article, "bundle": bundle, "marker": BROWSER_MARKER,
        }) + ";\n" + """
const fresh = await context.newPage();
try {
  await fresh.goto('data:text/html;charset=utf-8,' + encodeURIComponent(INPUT.article));
  const evidence = await fresh.evaluate(async (source) => {
    const violations = [];
    document.addEventListener('securitypolicyviolation', event => {
      violations.push({ directive: event.violatedDirective, blocked: event.blockedURI });
    });
    (0, eval)(source);
    if (typeof globalThis.__kryptonExtract !== 'function') throw new Error('missing __kryptonExtract');
    const result = await Promise.race([
      globalThis.__kryptonExtract(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('extraction timeout')), 10000))
    ]);
    await new Promise(resolve => setTimeout(resolve, 0));
    return { result, violations, title: document.title };
  }, INPUT.bundle);
  return INPUT.marker + JSON.stringify({ status: 'completed', evidence });
} catch (error) {
  return INPUT.marker + JSON.stringify({ status: 'failed', detail: String(error) });
} finally {
  await fresh.close();
}
"""
        payload = json.dumps({"code": code, "timeoutMs": 20000}).encode()
        result = ctx.run(command + ["-"], cwd=project, env=dict(os.environ), input=payload,
                         timeout=25, isolated=False)
        reply = _browser_result(result.stdout if result.stdout.strip() else result.stderr)
        _success(result, "browser extraction bridge")
        ctx.note("extension-browser-extraction", reply)
        validate_browser_evidence(reply)

    ctx.case("actual-bundle-extraction-in-fresh-network-blocked-page", extract)


CHECKS = {
    "native-artifacts": native_artifacts,
    "workflow-package": workflow_package,
    "extension-artifact": extension_artifact,
}
