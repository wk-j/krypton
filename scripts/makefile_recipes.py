"""Isolated, outcome-based Make recipe checks (not production artifact proof)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile

from makefile_verifier import Blocked, Context, ensure, file_digest, snapshot


# This is deliberately a closed command vocabulary. Filesystem operations in the
# recipes are never shimmed; the OS sandbox is the write-confinement boundary.
PRODUCER = r'''import json, os, pathlib, shutil, subprocess, sys
p = pathlib.Path
config = json.loads(p(os.environ["MAKEFILE_FIXTURE_CONFIG"]).read_text())
args = sys.argv[1:]
tool = p(sys.argv[0]).name
root = p(config["root"])
def event(name):
    row = json.dumps({"command": name, "args": args}) + "\n"
    fd = os.open(config["events"], os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.write(fd, row.encode())
    finally:
        os.close(fd)
event("invoke:" + tool)
def reject():
    event("unknown:" + tool)
    print("unsupported fixture command: " + tool + " " + repr(args), file=sys.stderr)
    sys.exit(97)
def begin(name):
    event(name)
    if config.get("fail") == name:
        print("injected producer failure: " + name, file=sys.stderr)
        sys.exit(41)
def done(name):
    event("complete:" + name)
def output(name, destination):
    if config.get("missing") == name:
        return
    source = p(config["inputs"]) / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        if destination.exists(): shutil.rmtree(destination)
        shutil.copytree(source, destination, symlinks=True)
    else:
        shutil.copy2(source, destination)
def barrier(which):
    if not config.get("barrier"): return
    event("barrier:" + which)
    if which == "app":
        with open(config["app_ready"], "w") as stream: stream.write("ready\n")
        with open(config["extension_ready"]) as stream: stream.read()
    else:
        with open(config["app_ready"]) as stream: stream.read()
        with open(config["extension_ready"], "w") as stream: stream.write("ready\n")
release = p(config["release"])
if tool == "cargo":
    if args == ["metadata", "--format-version", "1", "--no-deps", "--manifest-path", "src-tauri/Cargo.toml"]:
        begin("cargo:metadata")
        mode = config.get("metadata", "fixture")
        if mode == "real":
            sys.exit(subprocess.call([config["cargo"], *args]))
        if mode == "missing": sys.exit(42)
        if mode == "invalid":
            print("not cargo metadata")
        else:
            print(json.dumps({"target_directory": config["target"]}, separators=(",", ":")))
        sys.exit(0)
    if args == ["clean", "--manifest-path", "src-tauri/Cargo.toml"]:
        begin("cargo:clean")
        sys.exit(subprocess.call([config["cargo"], *args]))
    base = ["build", "--release", "--manifest-path", "src-tauri/Cargo.toml"]
    if args[:4] != base or len(args) != 6: reject()
    flag, binary = args[4:]
    if (flag, binary) not in [("--bin", "kryptonctl"), ("--bin", "krypton-bridge"), ("-p", "krypton-remote")]: reject()
    name = "cargo:" + binary
    begin(name)
    output(binary, release / binary)
    done(name)
elif tool == "npx":
    if args == ["tauri", "dev"]:
        begin("npx:tauri-dev")
        done("npx:tauri-dev")
    elif args == ["tauri", "build"]:
        begin("npx:tauri-build")
        barrier("app")
        output("Krypton.app", release / "bundle/macos/Krypton.app")
        done("npx:tauri-build")
    else: reject()
elif tool == "npm":
    if args == ["--prefix", "extension", "ci"]:
        name = "npm:extension-ci"
        begin(name)
        done(name)
    elif args == ["--prefix", "extension", "run", "build"]:
        name = "npm:extension-build"
        begin(name)
        barrier("extension")
        output("content.bundle.js", root / "extension/dist/content.bundle.js")
        done(name)
    elif args == ["ci"] and p.cwd() == root / "workflows-cli":
        begin("npm:workflows-ci")
        done("npm:workflows-ci")
    elif args == ["pack"] and p.cwd() == root / "workflows-cli":
        begin("npm:pack")
        output("krypton-workflows-1.2.3.tgz", p.cwd() / "krypton-workflows-1.2.3.tgz")
        done("npm:pack")
    elif args == ["install", "--global", "./workflows-cli/krypton-workflows-1.2.3.tgz"]:
        begin("npm:global-install")
        if not (root / args[-1]).is_file(): sys.exit(43)
        output("kwf", p(config["prefix"]) / "bin/kwf")
        done("npm:global-install")
    else: reject()
elif tool == "node":
    if args != ["-p", "require('./workflows-cli/package.json').version"]: reject()
    begin("node:version")
    print(json.loads((root / "workflows-cli/package.json").read_text())["version"])
else: reject()
'''


def _put(path: Path, content: bytes, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    path.chmod(mode)


def _inside(path: Path, owned: Path) -> None:
    ensure(path.resolve().is_relative_to(owned.resolve()), f"unsafe destination: {path}")
    ensure(path.parent.resolve().is_relative_to(owned.resolve()), f"unsafe destination parent: {path}")


class Fixture:
    """One independent project; the source Makefile is always copied verbatim."""

    def __init__(self, ctx: Context, label: str):
        self.ctx = ctx
        self.base = Path(tempfile.mkdtemp(prefix=label + "-", dir=ctx.work))
        self.root = self.base / "project with spaces"
        self.root.mkdir()
        source = ctx.root / "Makefile"
        if not source.is_file():
            raise Blocked(f"missing source Makefile: {source}")
        shutil.copyfile(source, self.root / "Makefile")
        ensure(source.read_bytes() == (self.root / "Makefile").read_bytes(), "Makefile copy changed bytes")
        helper = ctx.root / "scripts/makefile_cargo.py"
        if helper.is_file():
            (self.root / "scripts").mkdir()
            shutil.copyfile(helper, self.root / "scripts/makefile_cargo.py")
        self.install = self.base / "Applications with spaces"
        self.cli = self.base / "local bin with spaces"
        self.target = self.root / "src-tauri/target"
        self.release = self.target / "release"
        self.inputs = self.base / "producer inputs"
        self.prefix = self.base / "npm prefix"
        self.events_path = self.base / "events.jsonl"
        self.config_path = self.base / "fixture.json"
        self.env = ctx.environment(self.root)
        self.bin = self.base / "fixture bin"
        self.bin.mkdir()
        for tool in ("cargo", "npx", "npm", "node"):
            _put(self.bin / tool, ("#!" + sys.executable + "\n" + PRODUCER).encode(), 0o755)
        self.real_cargo = shutil.which("cargo", path=self.env.get("PATH"))
        self.env["PATH"] = str(self.bin) + os.pathsep + self.env["PATH"]
        self.env["MAKEFILE_FIXTURE_CONFIG"] = str(self.config_path)
        self.env["npm_config_prefix"] = str(self.prefix)
        self.config = {
            "root": str(self.root), "target": str(self.target), "release": str(self.release),
            "inputs": str(self.inputs), "events": str(self.events_path),
            "prefix": str(self.prefix), "cargo": self.real_cargo,
        }
        _put(self.root / "src-tauri/Cargo.toml", b'[package]\nname = "makefile-probe"\nversion = "0.1.0"\nedition = "2021"\n')
        for name in ("kryptonctl", "krypton-bridge", "krypton-remote"):
            _put(self.root / f"src-tauri/src/bin/{name}.rs", f'fn main() {{ println!("{name} real cargo probe"); }}\n'.encode())
            _put(self.inputs / name, ("new " + name + " generation\n").encode(), 0o755)
        _put(self.root / "workflows-cli/package.json", b'{"name":"krypton-workflows","version":"1.2.3"}\n')
        _put(self.inputs / "Krypton.app/Contents/MacOS/Krypton", b"new app executable\n", 0o755)
        _put(self.inputs / "Krypton.app/Contents/Resources/deep/resource", b"new nested resource\n")
        _put(self.inputs / "Krypton.app/Contents/Resources/remote-binaries/kryptonctl", b"new packaged helper\n", 0o755)
        (self.inputs / "Krypton.app/Contents/Resources/resource-link").symlink_to("deep/resource")
        _put(self.inputs / "content.bundle.js", b"new extension generation\n")
        _put(self.inputs / "krypton-workflows-1.2.3.tgz", b"fixture lifecycle package, not a production tarball\n")
        _put(self.inputs / "kwf", b"new workflow executable\n", 0o755)
        self.install.mkdir()
        self.cli.mkdir()
        _put(self.install / "Krypton.app/Contents/old-only", b"old app\n")
        _put(self.cli / "kryptonctl", b"old control\n", 0o755)
        _put(self.cli / "krypton-bridge", b"old bridge\n", 0o755)
        _put(self.install / "Neighbor.app/keep", b"neighbor app\n")
        _put(self.cli / "unrelated", b"unrelated executable\n", 0o751)
        _put(self.prefix / "bin/kwf", b"old workflow\n", 0o755)
        _put(self.base / "outside-project-sentinel", b"outside project\n")
        self.old = self.installed()
        self.unrelated = self.protected()

    def installed(self) -> dict:
        return {"app": snapshot(self.install / "Krypton.app"), "ctl": snapshot(self.cli / "kryptonctl"),
                "bridge": snapshot(self.cli / "krypton-bridge"), "kwf": snapshot(self.prefix / "bin/kwf")}

    def protected(self) -> dict:
        return {"neighbor": snapshot(self.install / "Neighbor.app"), "unrelated": snapshot(self.cli / "unrelated"),
                "outside": snapshot(self.base / "outside-project-sentinel")}

    def event_records(self) -> list[dict]:
        if not self.events_path.exists():
            return []
        return [json.loads(row) for row in self.events_path.read_text().splitlines()]

    def events(self) -> list[str]:
        return [row["command"] for row in self.event_records()]

    def configure_release(self, target: Path, native: str | None = None) -> None:
        self.target = target
        self.release = target / native / "release" if native else target / "release"
        self.config.update(target=str(target), release=str(self.release))

    def run(self, target: str, *, parallel: bool = False):
        for path in (self.install, self.cli, self.target, self.root / "dist", self.prefix):
            _inside(path, self.base)
        self.config_path.write_text(json.dumps(self.config))
        before = self.installed()
        command = ["make", "--no-print-directory"]
        if parallel:
            command.append("-j4")
        command.extend([target, f"INSTALL_DIR={self.install}", f"CLI_INSTALL_DIR={self.cli}"])
        result = self.ctx.run(command, cwd=self.root, env=self.env, timeout=10)
        self.ctx.note(self.base.name + ":" + target + ":" + str(len(self.ctx.notes)), {
            "makefileSha256": file_digest(self.root / "Makefile"), "before": before,
            "fixtureInputs": snapshot(self.inputs),
            "fixtureOnly": True, "fixtureConfiguration": dict(self.config),
            "after": self.installed(), "protected": self.protected(), "events": self.events(),
            "invocations": self.event_records(),
            "exitCode": result.returncode, "stdout": result.stdout.decode(errors="replace"),
            "stderr": result.stderr.decode(errors="replace"),
        })
        return result

    def unchanged(self) -> None:
        ensure(self.installed() == self.old, "failed producer or missing input changed the previous installation")
        ensure(self.protected() == self.unrelated, "unrelated files changed")

    def installed_new(self) -> None:
        expected = snapshot(self.inputs / "Krypton.app")
        ensure(snapshot(self.install / "Krypton.app") == expected, "installed app bytes, modes, resources or symlinks differ")
        for name in ("kryptonctl", "krypton-bridge"):
            installed = self.cli / name
            ensure(installed.is_file(), f"missing installed {name}")
            ensure(file_digest(installed) == file_digest(self.inputs / name), f"wrong installed {name} bytes")
            ensure(stat.S_IMODE(installed.stat().st_mode) == 0o755, f"wrong installed {name} mode")
        ensure(self.protected() == self.unrelated, "installation damaged unrelated files")


def _ok(result, description: str) -> None:
    ensure(result.returncode == 0, description + ": " + result.stderr.decode(errors="replace"))


def install_roundtrip(ctx: Context) -> None:
    def run():
        f = Fixture(ctx, "roundtrip")
        _ok(f.run("install"), "first install failed")
        f.installed_new()
        first = f.installed()
        _ok(f.run("install"), "second install failed")
        f.installed_new()
        ensure(f.installed() == first, "second install changed installed content")
    ctx.case("spaces, resources, replacement and repeat install", run)


def install_failures(ctx: Context) -> None:
    for producer in ("npx:tauri-build", "npm:extension-ci", "npm:extension-build", "cargo:kryptonctl", "cargo:krypton-bridge"):
        def prerequisite(producer=producer):
            f = Fixture(ctx, "install-prerequisite")
            f.config["fail"] = producer
            result = f.run("install")
            ensure(result.returncode != 0, f"install accepted failed {producer}")
            f.unchanged()
        ctx.case("previous install retained after " + producer, prerequisite)
    for missing in ("Krypton.app", "kryptonctl", "krypton-bridge"):
        def absent(missing=missing):
            f = Fixture(ctx, "install-missing")
            f.config["missing"] = missing
            result = f.run("install")
            ensure(result.returncode != 0, f"install accepted missing {missing}")
            f.unchanged()
        ctx.case("previous install retained with missing " + missing, absent)

    def copy_failure():
        f = Fixture(ctx, "copy-failure")
        # The missing destination parent makes real cp fail after rm -rf of
        # the absent child succeeds, independently of the worker's privileges.
        f.install = f.base / "absent destination parent" / "Applications"
        old_cli = {name: snapshot(f.cli / name) for name in ("kryptonctl", "krypton-bridge")}
        result = f.run("install")
        ensure(result.returncode != 0, "copy failure was suppressed")
        ensure({name: snapshot(f.cli / name) for name in old_cli} == old_cli, "CLI install continued after app copy failure")
        ensure("Installed to " + str(f.install / "Krypton.app") not in result.stdout.decode(errors="replace"), "claimed success after failed app copy")
    ctx.case("real copy failure stops subsequent CLI installs", copy_failure)

    def cli_failure():
        f = Fixture(ctx, "cli-copy-failure")
        # install(1) cannot replace a nonempty directory with an executable.
        (f.cli / "kryptonctl").unlink()
        _put(f.cli / "kryptonctl/kryptonctl/keep", b"directory conflict\n")
        old_bridge = snapshot(f.cli / "krypton-bridge")
        result = f.run("install")
        ensure(result.returncode != 0, "CLI install failure was suppressed")
        ensure(snapshot(f.cli / "krypton-bridge") == old_bridge, "bridge install continued after failed control CLI install")
    ctx.case("real install failure stops subsequent bridge install", cli_failure)


def _real_cargo(f: Fixture, args: list[str]):
    if not f.real_cargo:
        raise Blocked("cargo is required for real tiny-crate metadata/build")
    return f.ctx.run([f.real_cargo, *args], cwd=f.root, env=f.env, timeout=30)


def cargo_paths(ctx: Context) -> None:
    for variant in ("default", "environment", "root-config", "environment-over-config", "spaces", "explicit-native"):
        def matrix(variant=variant):
            f = Fixture(ctx, "cargo-" + variant)
            native = None
            target = f.target
            if variant in ("root-config", "environment-over-config", "explicit-native"):
                target = f.root / "configured-target"
                config = "[build]\ntarget-dir = " + json.dumps(str(target)) + "\n"
                if variant == "explicit-native":
                    if not shutil.which("rustc", path=f.env["PATH"]):
                        raise Blocked("rustc is required to discover the native target")
                    info = ctx.run(["rustc", "-vV"], cwd=f.root, env=f.env)
                    _ok(info, "rustc host discovery failed")
                    native = next((line.split(": ", 1)[1] for line in info.stdout.decode().splitlines() if line.startswith("host: ")), None)
                    ensure(native is not None, "rustc did not report host target")
                    config += "target = " + json.dumps(native) + "\n"
                _put(f.root / ".cargo/config.toml", config.encode())
            if variant in ("environment", "environment-over-config", "spaces"):
                target = f.base / ("actual cargo output with spaces" if variant == "spaces" else "environment-target")
                f.env["CARGO_TARGET_DIR"] = str(target)
            f.configure_release(target, native)
            f.config["metadata"] = "real"
            metadata = _real_cargo(f, ["metadata", "--format-version", "1", "--no-deps", "--manifest-path", "src-tauri/Cargo.toml"])
            _ok(metadata, "real Cargo metadata failed")
            actual_target = Path(json.loads(metadata.stdout)["target_directory"])
            ensure(actual_target == target, f"Cargo metadata target mismatch: {actual_target}")
            build = _real_cargo(f, ["build", "--offline", "--release", "--manifest-path", "src-tauri/Cargo.toml", "--bin", "kryptonctl"])
            _ok(build, "tiny real Cargo build failed")
            actual = f.release / "kryptonctl"
            ensure(actual.is_file(), f"real Cargo binary missing from expected path {actual}")
            shutil.copy2(actual, f.inputs / "kryptonctl")
            if native:
                # A stale host artifact must never be silently chosen instead of
                # the real explicitly targeted build.
                _put(target / "release/kryptonctl", b"stale host control\n", 0o755)
                _put(target / "release/krypton-bridge", b"stale host bridge\n", 0o755)
                shutil.copytree(f.inputs / "Krypton.app", target / "release/bundle/macos/Krypton.app")
            result = f.run("install")
            ctx.note(f.base.name + ":cargo-output", {"metadata": json.loads(metadata.stdout), "binary": str(actual), "sha256": file_digest(actual), "nativeTarget": native})
            if native and result.returncode != 0:
                f.unchanged()
                ensure(b"target" in result.stderr.lower() or b"directory" in result.stderr.lower(), "explicit target rejected without a path diagnostic")
            else:
                _ok(result, "install failed for actual Cargo output location")
                f.installed_new()
        ctx.case("real Cargo output: " + variant, matrix)
    for mode in ("missing", "invalid"):
        for target in ("build", "install", "remote-runtime"):
            def unavailable(mode=mode, target=target):
                f = Fixture(ctx, "metadata-" + mode)
                f.config["metadata"] = mode
                result = f.run(target)
                ensure(result.returncode != 0, f"{target} accepted {mode} metadata")
                f.unchanged()
            ctx.case(f"{mode} metadata rejects {target} without install mutation", unavailable)
        for target in ("dev", "extension", "install-kwf", "uninstall", "clean"):
            def independent(mode=mode, target=target):
                f = Fixture(ctx, "metadata-independent")
                f.config["metadata"] = mode
                if target == "clean" and not f.real_cargo:
                    raise Blocked("cargo required for real clean")
                _ok(f.run(target), f"{target} incorrectly requires valid Cargo metadata")
                ensure(f.protected() == f.unrelated, "independent target damaged unrelated files")
            ctx.case(f"{mode} metadata leaves {target} usable", independent)


def deletion_boundaries(ctx: Context) -> None:
    def build_cleanup():
        f = Fixture(ctx, "dmg-cleanup")
        stale = ["bundle/macos/Krypton_old.dmg", "bundle/macos/rw.old.dmg", "bundle/dmg/Krypton_old.dmg"]
        keep = ["bundle/macos/Other.dmg", "bundle/dmg/Other.dmg", "bundle/dmg/rw.other.dmg", "bundle/macos/Krypton-neighbor.app/keep", "bundle/macos/Krypton.dmg"]
        for name in stale + keep:
            _put(f.release / name, name.encode())
        retained = {name: snapshot(f.release / name) for name in keep}
        _ok(f.run("build"), "build cleanup failed")
        ensure(all(not (f.release / name).exists() for name in stale), "stale documented DMG was not removed")
        ensure({name: snapshot(f.release / name) for name in keep} == retained, "build cleanup removed unrelated output")
        ensure(f.protected() == f.unrelated, "build cleanup escaped output tree")
    ctx.case("build DMG cleanup confines deletion to documented stale patterns", build_cleanup)

    def uninstall():
        f = Fixture(ctx, "uninstall")
        for _ in range(2):
            _ok(f.run("uninstall"), "uninstall failed")
            ensure(not (f.install / "Krypton.app").exists(), "uninstall retained app")
            ensure(not (f.cli / "kryptonctl").exists() and not (f.cli / "krypton-bridge").exists(), "uninstall retained a CLI")
            ensure(f.protected() == f.unrelated, "uninstall deleted unrelated files")
            ensure(snapshot(f.prefix / "bin/kwf") == f.old["kwf"], "uninstall removed independent workflow CLI")
    ctx.case("uninstall twice preserves unrelated app, CLI and outside sentinel", uninstall)

    def clean():
        f = Fixture(ctx, "clean")
        _ok(_real_cargo(f, ["build", "--offline", "--manifest-path", "src-tauri/Cargo.toml", "--bin", "kryptonctl"]), "tiny pre-clean build failed")
        _put(f.root / "dist/generated", b"frontend output\n")
        _put(f.root / "node_modules/keep", b"dependency\n")
        _put(f.root / "neighbor-target/keep", b"neighbor cargo tree\n")
        keep = ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/src", "node_modules", "neighbor-target"]
        retained = {name: snapshot(f.root / name) for name in keep}
        for _ in range(2):
            _ok(f.run("clean"), "clean failed")
            ensure(not (f.root / "dist").exists(), "clean retained frontend output")
            ensure(not (f.target / "debug/kryptonctl").exists(), "clean retained Cargo-managed binary")
            ensure({name: snapshot(f.root / name) for name in keep} == retained, "clean deleted source, lockfile, dependencies or neighboring output")
            f.unchanged()
    ctx.case("real Cargo clean twice preserves source and neighboring output", clean)


def parallel_and_phony(ctx: Context) -> None:
    def parallel():
        f = Fixture(ctx, "parallel")
        app_ready = f.base / "app-ready.fifo"
        extension_ready = f.base / "extension-ready.fifo"
        os.mkfifo(app_ready)
        os.mkfifo(extension_ready)
        f.config.update(barrier=True, app_ready=str(app_ready), extension_ready=str(extension_ready))
        _ok(f.run("install", parallel=True), "parallel install failed or consumed incomplete producers")
        f.installed_new()
        ensure(snapshot(f.root / "extension/dist/content.bundle.js") == snapshot(f.inputs / "content.bundle.js"), "parallel extension incomplete")
        events = f.events()
        ensure("barrier:app" in events and "barrier:extension" in events, "both producers did not reach the explicit barrier")
        for name in ("npx:tauri-build", "npm:extension-build", "cargo:kryptonctl", "cargo:krypton-bridge"):
            ensure("complete:" + name in events, f"parallel producer {name} incomplete")
    ctx.case("parallel install waits for barrier-controlled app and extension producers", parallel)
    expected = {"dev": "npx:tauri-dev", "build": "npx:tauri-build", "extension": "npm:extension-build", "remote-runtime": "cargo:krypton-remote", "install-kwf": "npm:global-install", "install": "npx:tauri-build"}
    for target in ("dev", "build", "extension", "remote-runtime", "install-kwf", "install", "uninstall", "clean"):
        def collision(target=target):
            f = Fixture(ctx, "phony-" + target)
            if target == "extension":
                (f.root / target).mkdir()
            else:
                _put(f.root / target, b"ordinary target-name file\n")
            if target == "clean" and not f.real_cargo:
                raise Blocked("cargo is required for real clean")
            if target == "clean":
                _put(f.root / "dist/old", b"old frontend\n")
            _ok(f.run(target), f"target-name collision prevented {target}")
            if target in expected:
                ensure(expected[target] in f.events(), f"file named {target} suppressed its producer")
            if target == "install": f.installed_new()
            if target == "remote-runtime":
                ensure(snapshot(f.release / "krypton-remote") == snapshot(f.inputs / "krypton-remote"), "remote-runtime claimed success without executable output")
            if target == "uninstall": ensure(not (f.install / "Krypton.app").exists(), "file named uninstall suppressed deletion")
            if target == "clean": ensure(not (f.root / "dist").exists(), "file named clean suppressed deletion")
            ensure(f.protected() == f.unrelated, "target-name case damaged unrelated files")
        ctx.case("existing target path cannot suppress " + target, collision)


FAILURE_BOUNDARIES = {
    "dev": [("npx:tauri-dev", [])],
    "build": [("npx:tauri-build", ["cargo:kryptonctl", "cargo:krypton-bridge"]), ("cargo:kryptonctl", ["cargo:krypton-bridge"]), ("cargo:krypton-bridge", [])],
    "extension": [("npm:extension-ci", ["npm:extension-build"]), ("npm:extension-build", [])],
    "remote-runtime": [("cargo:krypton-remote", [])],
    "install-kwf": [("npm:workflows-ci", ["npm:pack", "npm:global-install"]), ("npm:pack", ["npm:global-install"]), ("node:version", ["npm:global-install"]), ("npm:global-install", [])],
}

_DOWNSTREAM_PREFIXES = {
    "cargo:kryptonctl": ("cargo", ["build"]),
    "cargo:krypton-bridge": ("cargo", ["build"]),
    "npm:extension-build": ("npm", ["--prefix", "extension", "run"]),
    "npm:pack": ("npm", ["pack"]),
    "npm:global-install": ("npm", ["install", "--global"]),
}


def failure_propagation(ctx: Context) -> None:
    for target, boundaries in FAILURE_BOUNDARIES.items():
        for producer, downstream in boundaries:
            def injected(target=target, producer=producer, downstream=downstream):
                f = Fixture(ctx, "producer-failure")
                f.config["fail"] = producer
                result = f.run(target)
                ensure(producer in f.events(), f"failure boundary {producer} was not exercised")
                ensure(result.returncode != 0, f"{target} suppressed {producer} failure")
                records = f.event_records()
                failed_at = next(index for index, row in enumerate(records) if row["command"] == producer)
                for consumer in downstream:
                    tool, prefix = _DOWNSTREAM_PREFIXES[consumer]
                    attempted = any(row["command"] == "invoke:" + tool and row["args"][:len(prefix)] == prefix
                                    for row in records[failed_at + 1:])
                    ensure(not attempted, f"downstream consumer {consumer} invoked after {producer} failure")
                f.unchanged()
                if target == "install-kwf":
                    ensure("Installed kwf." not in result.stdout.decode(errors="replace"), "failed workflow install claimed success")
                if target == "remote-runtime":
                    ensure("Built " not in result.stdout.decode(errors="replace"), "failed remote-runtime claimed success")
            ctx.case(target + " propagates " + producer, injected)
    for target, artifact in (("remote-runtime", "krypton-remote"), ("extension", "content.bundle.js"), ("install-kwf", "kwf")):
        def produced(target=target, artifact=artifact):
            f = Fixture(ctx, "producer-success")
            _ok(f.run(target), target + " positive control failed")
            path = {"remote-runtime": f.release / artifact, "extension": f.root / "extension/dist" / artifact, "install-kwf": f.prefix / "bin" / artifact}[target]
            ensure(snapshot(path) == snapshot(f.inputs / artifact), f"{target} did not produce the intended output")
            if target == "remote-runtime": ensure(os.access(path, os.X_OK), "remote runtime is not executable")
        ctx.case(target + " success requires actual expected output", produced)

    def unknown():
        f = Fixture(ctx, "unknown-producer")
        f.config_path.write_text(json.dumps(f.config))
        for command in (["cargo", "build", "--unexpected"], ["npm", "publish"], ["npx", "unapproved"], ["node", "-e", "unexpected"]):
            result = ctx.run(command, cwd=f.root, env=f.env)
            ensure(result.returncode != 0, "fixture accepted unknown command: " + repr(command))
        f.unchanged()
    ctx.case("fixture commands fail closed outside explicit producer vocabulary", unknown)


CHECKS = {
    "cargo-paths": cargo_paths,
    "install-roundtrip": install_roundtrip,
    "install-failures": install_failures,
    "deletion-boundaries": deletion_boundaries,
    "parallel-and-phony": parallel_and_phony,
    "failure-propagation": failure_propagation,
}
