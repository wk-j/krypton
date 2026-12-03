#!/usr/bin/env python3
"""Focused negative controls for the Makefile verifier's evidence and isolation."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

from makefile_verifier import (
    Blocked, Context, ensure, file_digest, snapshot, source_fingerprint,
    validate_artifacts, write_report,
)


class EvidenceTests(unittest.TestCase):
    def test_content_modes_and_links_change_tree_digest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            tree = Path(temporary) / "app"
            tree.mkdir()
            program = tree / "program"
            program.write_bytes(b"first generation")
            program.chmod(0o755)
            link = tree / "current"
            link.symlink_to("program")
            original = file_digest(tree)
            program.write_bytes(b"second generation")
            self.assertNotEqual(file_digest(tree), original)
            second = file_digest(tree)
            program.chmod(0o644)
            self.assertNotEqual(file_digest(tree), second)
            self.assertEqual(snapshot(tree)["current"]["target"], "program")
            link.unlink()
            link.symlink_to("missing-generation")
            self.assertNotEqual(file_digest(tree), second)

    def test_snapshot_does_not_follow_external_directory_link(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            outside = root / "outside"
            outside.mkdir()
            (outside / "private").write_text("must not be inventoried", encoding="utf-8")
            tree = root / "app"
            tree.mkdir()
            (tree / "escape").symlink_to(outside, target_is_directory=True)
            self.assertEqual(set(snapshot(tree)), {".", "escape"})

    def test_source_fingerprint_detects_dirty_source_not_generated_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "src").mkdir()
            (root / "src-tauri/target").mkdir(parents=True)
            source = root / "src/main.ts"
            source.write_text("original", encoding="utf-8")
            first = source_fingerprint(root)
            (root / "src-tauri/target/stale").write_text("ignored", encoding="utf-8")
            self.assertEqual(source_fingerprint(root), first)
            (root / "extension").mkdir()
            (root / "extension/.signing-key.pem").write_text("unit-test local signing material", encoding="utf-8")
            self.assertEqual(source_fingerprint(root), first, "Local signing keys are not portable source inputs")
            source.write_text("dirty edit", encoding="utf-8")
            self.assertNotEqual(source_fingerprint(root), first)

    def test_cargo_output_guard_changes_invalidate_artifact_provenance(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "scripts").mkdir()
            helper = root / "scripts/makefile_cargo.py"
            helper.write_text("original", encoding="utf-8")
            first = source_fingerprint(root)
            helper.write_text("changed output selection", encoding="utf-8")
            self.assertNotEqual(source_fingerprint(root), first)

    def test_blocked_or_empty_checks_cannot_emit_a_passing_junit_report(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx = Context(root, root / "worker")
            report = root / "result.xml"
            result = write_report(ctx, "empty", report)
            self.assertEqual(result["status"], "failed")
            self.assertEqual(ET.parse(report).getroot().get("errors"), "1")
            ctx = Context(root, root / "worker")
            def unavailable() -> None:
                raise Blocked("No real artifact")
            ctx.case("artifact unavailable", unavailable)
            result = write_report(ctx, "artifact", report)
            self.assertEqual(result["status"], "blocked")
            self.assertEqual(ET.parse(report).getroot().get("errors"), "1")
            self.assertEqual(ET.parse(report).getroot().get("skipped"), "0")

    def test_semantic_failure_survives_report_serialization(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx = Context(root, root / "worker")
            ctx.case("wrong installed bytes", lambda: ensure(b"old" == b"new", "Installed old generation"))
            result = write_report(ctx, "install", root / "result.xml")
            self.assertEqual(result["status"], "failed")
            failure = ET.parse(root / "result.xml").find("testcase/failure")
            self.assertIsNotNone(failure)
            self.assertIn("old generation", failure.get("message"))


class ProvenanceTests(unittest.TestCase):
    def make_manifest(self, root: Path) -> tuple[Context, Path, Path]:
        (root / "src").mkdir()
        (root / "src/main.ts").write_text("source snapshot", encoding="utf-8")
        artifact = root / "bundle.js"
        artifact.write_text("actual test artifact content", encoding="utf-8")
        log = root / "build.log"
        log.write_text("unit-test fixture producer completed", encoding="utf-8")
        manifest = root / "artifacts.json"
        manifest.write_text(json.dumps({
            "schemaVersion": 1, "sourceFingerprint": source_fingerprint(root),
            "version": "0.1.0", "target": "aarch64-apple-darwin", "signingPolicy": "local",
            "producer": {"command": "unit-test fixture producer", "environment": {"node": "test"},
                         "log": {"path": "build.log", "sha256": file_digest(log)}},
            "artifacts": {"extension-bundle": {"path": "bundle.js", "sha256": file_digest(artifact)}},
        }), encoding="utf-8")
        return Context(root, root / "worker", manifest), manifest, artifact

    def test_changed_artifact_or_build_log_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx, manifest, artifact = self.make_manifest(root)
            _, paths = validate_artifacts(ctx, ["extension-bundle"])
            self.assertEqual(paths["extension-bundle"], artifact.resolve())
            artifact.write_text("tampered bundle", encoding="utf-8")
            with self.assertRaisesRegex(AssertionError, "hash mismatch"):
                validate_artifacts(ctx, ["extension-bundle"])
            record = json.loads(manifest.read_text(encoding="utf-8"))
            record["artifacts"]["extension-bundle"]["sha256"] = file_digest(artifact)
            manifest.write_text(json.dumps(record), encoding="utf-8")
            (root / "build.log").write_text("different build", encoding="utf-8")
            with self.assertRaisesRegex(AssertionError, "producer.log"):
                validate_artifacts(ctx, ["extension-bundle"])

    def test_stale_source_cannot_reuse_artifact_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx, _, _ = self.make_manifest(root)
            (root / "src/main.ts").write_text("changed after build", encoding="utf-8")
            with self.assertRaisesRegex(AssertionError, "source fingerprint"):
                validate_artifacts(ctx, ["extension-bundle"])

    def test_missing_input_is_blocked_not_a_successful_empty_inventory(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx, _, artifact = self.make_manifest(root)
            with self.assertRaisesRegex(Blocked, "inventory entry"):
                validate_artifacts(ctx, ["kryptonctl"])
            artifact.unlink()
            with self.assertRaisesRegex(Blocked, "required artifact"):
                validate_artifacts(ctx, ["extension-bundle"])

    def test_external_symlink_artifact_cannot_hide_changed_content(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx, manifest, artifact = self.make_manifest(root)
            original = artifact.read_bytes()
            artifact.unlink()
            target = root / "outside.js"
            target.write_bytes(original)
            artifact.symlink_to(target)
            record = json.loads(manifest.read_text(encoding="utf-8"))
            record["artifacts"]["extension-bundle"]["sha256"] = file_digest(artifact)
            manifest.write_text(json.dumps(record), encoding="utf-8")
            with self.assertRaisesRegex(AssertionError, "symlink"):
                validate_artifacts(ctx, ["extension-bundle"])


class IsolationTests(unittest.TestCase):
    def test_worker_can_write_inside_but_not_modify_outside_canary(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            ctx = Context(root, root / "worker")
            inside = ctx.work / "allowed"
            canary = root / "outside-canary"
            canary.write_text("untouched", encoding="utf-8")
            try:
                result = ctx.run([sys.executable, "-c", "from pathlib import Path; Path('allowed').write_text('inside')"], cwd=ctx.work)
            except Blocked as error:
                self.skipTest(str(error))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(inside.read_text(encoding="utf-8"), "inside")
            result = ctx.run([sys.executable, "-c", f"from pathlib import Path; Path({str(canary)!r}).write_text('clobbered')"], cwd=ctx.work)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(canary.read_text(encoding="utf-8"), "untouched")
            result = ctx.run([sys.executable, "-c", "import socket; s=socket.socket(); s.bind(('127.0.0.1',0))"], cwd=ctx.work)
            self.assertNotEqual(result.returncode, 0, "Isolated worker unexpectedly opened a network listener")

    def test_environment_cannot_inherit_make_flags_or_real_install_prefix(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ctx = Context(root, root / "worker")
            previous = {key: os.environ.get(key) for key in ("MAKEFLAGS", "MAKEOVERRIDES", "CARGO_TARGET_DIR", "npm_config_prefix")}
            try:
                os.environ.update(MAKEFLAGS="-i", MAKEOVERRIDES="INSTALL_DIR=/Applications", CARGO_TARGET_DIR="/host-target", npm_config_prefix="/real-global-prefix")
                env = ctx.environment(ctx.work)
            finally:
                for key, value in previous.items():
                    if value is None:
                        os.environ.pop(key, None)
                    else:
                        os.environ[key] = value
            self.assertNotIn("MAKEFLAGS", env)
            self.assertNotIn("MAKEOVERRIDES", env)
            self.assertNotIn("CARGO_TARGET_DIR", env)
            self.assertTrue(Path(env["npm_config_prefix"]).is_relative_to(ctx.work))


if __name__ == "__main__":
    unittest.main()
