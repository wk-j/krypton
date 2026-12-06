"""Shared isolation, evidence and provenance for the Makefile checks (spec 408)."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import time
from typing import Callable
import xml.etree.ElementTree as ET


class Blocked(Exception):
    """A required input or isolation capability is unavailable."""


def ensure(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def snapshot(path: Path) -> dict[str, dict]:
    """Describe content, permissions and links without following directory links."""
    if not path.exists() and not path.is_symlink():
        return {}
    result: dict[str, dict] = {}

    def record(item: Path) -> None:
        info = item.lstat()
        entry: dict = {"mode": stat.S_IMODE(info.st_mode)}
        if stat.S_ISLNK(info.st_mode):
            entry.update(type="symlink", target=os.readlink(item))
        elif stat.S_ISREG(info.st_mode):
            with item.open("rb") as stream:
                entry.update(type="file", sha256=hashlib.file_digest(stream, "sha256").hexdigest())
        elif stat.S_ISDIR(info.st_mode):
            entry["type"] = "directory"
        else:
            raise AssertionError(f"Unsupported artifact file type: {item}")
        result[str(item.relative_to(path))] = entry

    record(path)
    if path.is_dir() and not path.is_symlink():
        for directory, dirs, files in os.walk(path, followlinks=False):
            for name in sorted(dirs + files):
                record(Path(directory) / name)
    return dict(sorted(result.items()))


def file_digest(path: Path) -> str:
    ensure(path.exists() or path.is_symlink(), f"Missing artifact: {path}")
    if path.is_file() and not path.is_symlink():
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()
    body = json.dumps(snapshot(path), sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(body).hexdigest()


def source_fingerprint(root: Path) -> str:
    """Hash build inputs, including dirty files; exclude generated output."""
    inputs: dict[str, dict] = {}
    trees = ("src", "src-tauri", "extension", "workflows-cli", ".cargo")
    excluded = {"target", "node_modules", "dist", ".git", "remote-binaries", "gen", "__pycache__"}
    singles = (
        "Makefile", "package.json", "package-lock.json", "index.html", "tsconfig.json",
        "vite.config.ts", "vite.loopback.config.ts", "vite.web.config.ts", "rust-toolchain.toml", "rust-toolchain",
        ".npmrc", "scripts/stage-remote-runtime.sh", "scripts/makefile_cargo.py",
    )
    paths = [root / name for name in singles if (root / name).exists()]
    for name in trees:
        base = root / name
        if not base.is_dir():
            continue
        for directory, dirs, files in os.walk(base, followlinks=False):
            dirs[:] = sorted(child for child in dirs
                             if child not in excluded and (not child.startswith(".") or child == ".cargo"))
            for child in sorted(files):
                if child.startswith(".") or child.endswith((".tgz", ".pyc")):
                    continue
                paths.append(Path(directory) / child)
            paths.extend(Path(directory) / child for child in dirs if (Path(directory) / child).is_symlink())
    for path in paths:
        entry = snapshot(path)["."]
        inputs[str(path.relative_to(root))] = entry
    body = json.dumps(inputs, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(body).hexdigest()


@dataclass
class CaseResult:
    name: str
    status: str
    message: str
    duration: float


class Context:
    def __init__(self, root: Path, work: Path, artifacts: Path | None = None):
        self.root = root.resolve()
        self.work = work.resolve()
        self.work.mkdir(parents=True, exist_ok=True)
        self.artifacts = artifacts.resolve() if artifacts is not None else None
        self.results: list[CaseResult] = []
        self.notes: dict[str, object] = {}

    def case(self, name: str, action: Callable[[], None]) -> None:
        started = time.monotonic()
        status, message = "passed", ""
        try:
            action()
        except Blocked as error:
            status, message = "blocked", str(error)
        except AssertionError as error:
            status, message = "failed", str(error)
        except Exception as error:
            status, message = "error", f"{type(error).__name__}: {error}"
        self.results.append(CaseResult(name, status, message, time.monotonic() - started))

    def note(self, label: str, data: object) -> None:
        self.notes[label] = data

    def environment(self, cwd: Path) -> dict[str, str]:
        env = {key: value for key, value in os.environ.items()
               if key in {"PATH", "LANG", "LC_ALL", "LC_CTYPE", "SystemRoot", "PATHEXT"}}
        for name in ("home", "cargo-home", "tmp", "npm-prefix", "npm-cache"):
            (self.work / name).mkdir(exist_ok=True)
        env.update(
            HOME=str(self.work / "home"), CARGO_HOME=str(self.work / "cargo-home"),
            RUSTUP_HOME=os.environ.get("RUSTUP_HOME", str(Path.home() / ".rustup")),
            TMPDIR=str(self.work / "tmp"), TMP=str(self.work / "tmp"), TEMP=str(self.work / "tmp"),
            npm_config_prefix=str(self.work / "npm-prefix"),
            npm_config_cache=str(self.work / "npm-cache"), npm_config_offline="true",
            npm_config_audit="false", npm_config_fund="false", npm_config_update_notifier="false",
            PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1", PWD=str(cwd),
        )
        return env

    def _isolation_prefix(self) -> list[str]:
        if sys.platform == "darwin" and Path("/usr/bin/sandbox-exec").is_file():
            # sandbox-exec resolves paths against the canonical /private/... tree.
            directory = json.dumps(str(self.work))
            profile = (
                '(version 1)(allow default)(deny file-write*)(deny network*)'
                f'(allow file-write* (subpath {directory}) (literal "/dev/null"))'
            )
            return ["/usr/bin/sandbox-exec", "-p", profile]
        bwrap = shutil.which("bwrap")
        if sys.platform.startswith("linux") and bwrap:
            return [bwrap, "--die-with-parent", "--new-session", "--unshare-net",
                    "--ro-bind", "/", "/", "--bind", str(self.work), str(self.work), "--"]
        raise Blocked("OS-enforced isolation unavailable (requires macOS sandbox-exec or Linux bwrap)")

    def run(self, command: list[str], *, cwd: Path, env: dict[str, str] | None = None,
            input: bytes | None = None, timeout: float = 10, isolated: bool = True) -> subprocess.CompletedProcess[bytes]:
        cwd = cwd.resolve()
        ensure(cwd.is_relative_to(self.work), f"Command cwd is outside owned workspace: {cwd}")
        actual = self._isolation_prefix() + command if isolated else command
        started = time.monotonic()
        try:
            process = subprocess.Popen(actual, cwd=cwd, env=env if env is not None else self.environment(cwd),
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                       start_new_session=True)
        except FileNotFoundError as error:
            raise Blocked(f"Required executable unavailable: {command[0]}") from error
        try:
            stdout, stderr = process.communicate(input=input, timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            stdout, stderr = process.communicate()
            self._command_note(command, cwd, -signal.SIGKILL, stdout, stderr, started, env)
            raise AssertionError(f"Command timed out after {timeout}s: {command}") from None
        self._command_note(command, cwd, process.returncode, stdout, stderr, started, env)
        diagnostics = stderr.decode("utf-8", errors="replace")
        if process.returncode and (
            "sandbox_apply: Operation not permitted" in diagnostics
            or "sandbox-exec: execvp()" in diagnostics
            or (actual[0].endswith("bwrap") and any(text in diagnostics for text in
                ("Creating new namespace failed", "No permissions to create", "Operation not permitted")))
        ):
            raise Blocked(f"Isolation backend cannot launch this worker: {diagnostics.strip()}")
        return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)

    def _command_note(self, command: list[str], cwd: Path, code: int, stdout: bytes, stderr: bytes,
                      started: float, env: dict[str, str] | None) -> None:
        entries = self.notes.setdefault("commands", [])
        ensure(isinstance(entries, list), "Command evidence must be a list")
        selected = env if env is not None else self.environment(cwd)
        entries.append({"argv": command, "cwd": str(cwd), "exitCode": code,
                        "duration": time.monotonic() - started,
                        "stdout": stdout.decode("utf-8", errors="replace"),
                        "stderr": stderr.decode("utf-8", errors="replace"),
                        "environment": {key: value for key, value in selected.items()
                                        if key in {"CARGO_TARGET_DIR", "CARGO_BUILD_TARGET", "RUSTUP_HOME", "HOME", "PATH"}
                                        or key.startswith("npm_config_")}})


def validate_artifacts(ctx: Context, required: list[str]) -> tuple[dict, dict[str, Path]]:
    if ctx.artifacts is None or not ctx.artifacts.is_file():
        raise Blocked("Missing real-artifact manifest; supply --artifacts or KRYPTON_ATTEST_ARTIFACTS")
    manifest = json.loads(ctx.artifacts.read_text(encoding="utf-8"))
    ensure(isinstance(manifest, dict) and manifest.get("schemaVersion") == 1, "Invalid artifact manifest schemaVersion")
    ensure(manifest.get("sourceFingerprint") == source_fingerprint(ctx.root), "Artifact source fingerprint does not match current build inputs")
    ensure(isinstance(manifest.get("version"), str) and bool(manifest["version"]), "Missing artifact version")
    ensure(isinstance(manifest.get("target"), str) and bool(manifest["target"]), "Missing artifact target")
    ensure(manifest.get("signingPolicy") in {"local", "public"}, "Unknown signing policy")
    producer = manifest.get("producer")
    ensure(isinstance(producer, dict), "Missing build producer provenance")
    ensure(isinstance(producer.get("command"), str) and bool(producer["command"].strip()), "Missing actual producing build command")
    ensure(isinstance(producer.get("environment"), dict) and bool(producer["environment"]), "Missing producer build environment")
    parent = ctx.artifacts.parent

    def validated_path(entry: object, label: str) -> Path:
        ensure(isinstance(entry, dict), f"Missing inventory entry: {label}")
        ensure(isinstance(entry.get("path"), str) and bool(entry["path"]), f"Missing path: {label}")
        path = parent / entry["path"]
        if not path.exists() and not path.is_symlink():
            raise Blocked(f"Missing required artifact input: {label}: {path}")
        ensure(not path.is_symlink(), f"Top-level artifact symlink is not permitted: {label}")
        if path.is_dir():
            base = path.resolve()
            for relative, value in snapshot(path).items():
                if value["type"] == "symlink":
                    ensure((path / relative).resolve().is_relative_to(base),
                           f"Artifact symlink escapes its inventoried tree: {label}/{relative}")
        ensure(entry.get("sha256") == file_digest(path), f"Artifact hash mismatch: {label}")
        return path.resolve()

    log = validated_path(producer.get("log"), "producer.log")
    ensure(log.is_file() and log.stat().st_size > 0, "Build producer log is empty or not a file")
    assets = manifest.get("artifacts")
    ensure(isinstance(assets, dict), "Missing artifact inventory")
    paths: dict[str, Path] = {}
    for key in required:
        if key not in assets:
            raise Blocked(f"Missing required artifact inventory entry: {key}")
        paths[key] = validated_path(assets[key], key)
    ctx.note("artifact-manifest", manifest)
    ctx.note("verified-artifacts", {key: {"path": str(path), "sha256": file_digest(path)} for key, path in paths.items()})
    return manifest, paths


def write_report(ctx: Context, check: str, report: Path) -> dict:
    if not ctx.results:
        ctx.results.append(CaseResult("no-cases", "error", "No verification cases executed", 0))
    counts = {status: sum(result.status == status for result in ctx.results)
              for status in ("passed", "failed", "blocked", "error")}
    suite = ET.Element("testsuite", name=check, tests=str(len(ctx.results)),
                       failures=str(counts["failed"]), errors=str(counts["error"] + counts["blocked"]),
                       skipped="0", time=f"{sum(result.duration for result in ctx.results):.6f}")
    for result in ctx.results:
        case = ET.SubElement(suite, "testcase", name=result.name, classname=check, time=f"{result.duration:.6f}")
        if result.status != "passed":
            element = "failure" if result.status == "failed" else "error"
            ET.SubElement(case, element, type=result.status, message=result.message).text = result.message
    report.parent.mkdir(parents=True, exist_ok=True)
    ET.indent(suite)
    ET.ElementTree(suite).write(report, encoding="utf-8", xml_declaration=True)
    evidence = report.with_suffix(".evidence.json")
    evidence.write_text(json.dumps({"check": check, "counts": counts, "notes": ctx.notes,
                                    "cases": [vars(result) for result in ctx.results]}, indent=2) + "\n", encoding="utf-8")
    status = "failed" if counts["failed"] or counts["error"] else "blocked" if counts["blocked"] else "passed"
    return {"check": check, "status": status, "counts": counts, "report": str(report), "evidence": str(evidence)}
