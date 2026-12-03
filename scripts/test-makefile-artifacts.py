#!/usr/bin/env python3
"""Bounded semantic negative controls; production artifacts are never fabricated."""

import copy
import io
import json
from pathlib import Path
import plistlib
import struct
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

import makefile_artifacts as artifacts
from makefile_verifier import Blocked


class NativeArtifactTests(unittest.TestCase):
    def native_fixture(self, root):
        app = root / "Krypton.app"
        (app / "Contents/MacOS").mkdir(parents=True)
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleExecutable": "krypton", "CFBundleShortVersionString": "1.2.3", "CFBundleVersion": "1.2.3",
        }))
        paths = {"app": app}
        for name in ("kryptonctl", "krypton-bridge"):
            paths[name] = root / name
            paths[name].write_bytes(name.encode())
            paths[name].chmod(0o755)
        main = app / "Contents/MacOS/krypton"
        main.write_bytes(b"main fixture for layout validation only")
        main.chmod(0o755)
        helpers = app / "Contents/Resources/remote-binaries/aarch64-apple-darwin"
        helpers.mkdir(parents=True)
        for name in ("kryptonctl", "krypton-remote"):
            paths[f"staged-{name}"] = root / f"staged-{name}"
            for target in (paths[f"staged-{name}"], helpers / name):
                target.write_bytes(name.encode())
                target.chmod(0o755)
        return app, paths, helpers

    def test_valid_layout_and_missing_packaged_helper(self):
        with tempfile.TemporaryDirectory() as directory:
            app, paths, helpers = self.native_fixture(Path(directory))
            self.assertEqual(set(artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")), {
                app / "Contents/MacOS/krypton", paths["kryptonctl"], paths["krypton-bridge"],
                helpers / "kryptonctl", helpers / "krypton-remote",
            })
            (helpers / "krypton-remote").unlink()
            with self.assertRaisesRegex(AssertionError, "missing or empty executable"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")

    def test_unsupported_or_traversing_native_target_is_rejected_first(self):
        with tempfile.TemporaryDirectory() as directory:
            for target in ("../../outside", "/absolute", "aarch64-unknown-linux-gnu", ""):
                with self.subTest(target=target):
                    with self.assertRaisesRegex(AssertionError, "unsupported macOS artifact target"):
                        artifacts.validate_native_layout(Path(directory) / "absent.app", {}, "1.2.3", target)

    def test_helper_bytes_and_mode_are_semantic_requirements(self):
        with tempfile.TemporaryDirectory() as directory:
            app, paths, helpers = self.native_fixture(Path(directory))
            helper = helpers / "kryptonctl"
            helper.write_bytes(b"wrong generation")
            with self.assertRaisesRegex(AssertionError, "differs from staged"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")
            helper.write_bytes(paths["staged-kryptonctl"].read_bytes())
            helper.chmod(0o700)
            with self.assertRaisesRegex(AssertionError, "wrong mode"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")
            helper.chmod(0o644)
            with self.assertRaisesRegex(AssertionError, "not executable"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")

    def test_app_version_executable_and_plist_are_checked(self):
        with tempfile.TemporaryDirectory() as directory:
            app, paths, _ = self.native_fixture(Path(directory))
            with self.assertRaisesRegex(AssertionError, "version disagrees"):
                artifacts.validate_native_layout(app, paths, "9.9.9", "aarch64-apple-darwin")
            (app / "Contents/MacOS/krypton").chmod(0o644)
            with self.assertRaisesRegex(AssertionError, "not executable"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")
            (app / "Contents/Info.plist").write_bytes(b"damaged plist")
            with self.assertRaisesRegex(AssertionError, "invalid app Info.plist"):
                artifacts.validate_native_layout(app, paths, "1.2.3", "aarch64-apple-darwin")

    def test_controller_noargs_contract_rejects_loader_and_credentials_errors(self):
        usage = b"kryptonctl: usage: kryptonctl acp capabilities\n"
        artifacts.validate_ctl_reply(1, b"", usage)
        for code, stdout, stderr in ((0, b"", usage), (-9, b"", usage),
                                     (1, b"unexpected", usage), (1, b"", b"dyld: library not loaded"),
                                     (1, b"", usage + b"credential descriptor missing")):
            with self.subTest(code=code, stdout=stdout, stderr=stderr):
                with self.assertRaises(AssertionError):
                    artifacts.validate_ctl_reply(code, stdout, stderr)

    def test_bridge_exact_native_frame_and_response(self):
        body = json.dumps({"error": "unknown_cmd", "detail": "attest-unknown"}).encode()
        frame = struct.pack("=I", len(body)) + body
        self.assertEqual(artifacts.validate_bridge_reply(0, frame)["error"], "unknown_cmd")
        other_endian = ">I" if sys.byteorder == "little" else "<I"
        wrong = json.dumps({"error": "unknown_cmd", "detail": "credentials"}).encode()
        invalid_frames = [b"", frame[:3], frame[:-1], frame + b"\n", frame + frame,
                          struct.pack(other_endian, len(body)) + body,
                          struct.pack("=I", 1) + b"{", struct.pack("=I", len(wrong)) + wrong]
        for invalid in invalid_frames:
            with self.subTest(frame=invalid):
                with self.assertRaises(AssertionError):
                    artifacts.validate_bridge_reply(0, invalid)
        with self.assertRaises(AssertionError):
            artifacts.validate_bridge_reply(-11, frame)

    def test_signing_policy_distinguishes_public_identity_from_local_adhoc(self):
        artifacts.validate_signature_policy("local", "Signature=adhoc\nTeamIdentifier=not set")
        artifacts.validate_signature_policy("public", "Authority=Developer ID Application: Test\nTeamIdentifier=ABC123")
        for details in ("Signature=adhoc\nTeamIdentifier=not set", "Authority=Test\nTeamIdentifier=not set",
                        "Authority=Untrusted Custom Certificate\nTeamIdentifier=ABC123", ""):
            with self.subTest(details=details):
                with self.assertRaises(AssertionError):
                    artifacts.validate_signature_policy("public", details)


class WorkflowPackageTests(unittest.TestCase):
    @staticmethod
    def tarball(root, *, entry=True, entry_bytes=b"#!/usr/bin/env node\n", bin_mapping=True, version="1.2.3"):
        path = root / "workflow.tgz"
        package = {"name": "krypton-workflows", "version": version}
        if bin_mapping:
            package["bin"] = {"kwf": "dist/cli.mjs"}
        with tarfile.open(path, "w:gz") as archive:
            members = [("package/package.json", json.dumps(package).encode())]
            if entry:
                members.append(("package/dist/cli.mjs", entry_bytes))
            for name, content in members:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
        return path

    def test_tarball_requires_actual_declared_entrypoint(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            package = artifacts.validate_workflow_tarball(self.tarball(root), "1.2.3")
            self.assertEqual(package["bin"]["kwf"], "dist/cli.mjs")
            for options in ({"entry": False}, {"entry_bytes": b""}, {"bin_mapping": False}):
                with self.subTest(options=options):
                    with self.assertRaisesRegex(AssertionError, "entrypoint|bin mapping"):
                        artifacts.validate_workflow_tarball(self.tarball(root, **options), "1.2.3")
            with self.assertRaisesRegex(AssertionError, "version disagrees"):
                artifacts.validate_workflow_tarball(self.tarball(root, version="0.0.0"), "1.2.3")
            broken = root / "broken.tgz"
            broken.write_bytes(b"not a tarball")
            with self.assertRaisesRegex(AssertionError, "invalid workflow tarball"):
                artifacts.validate_workflow_tarball(broken, "1.2.3")

    def test_package_paths_cannot_escape_or_substitute_symlink_entrypoint(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, link in (("package/dist/cli.mjs", True), ("../escaped", False)):
                path = root / "bad.tgz"
                with tarfile.open(path, "w:gz") as archive:
                    package = json.dumps({"name": "krypton-workflows", "version": "1.2.3",
                                          "bin": {"kwf": "dist/cli.mjs"}}).encode()
                    info = tarfile.TarInfo("package/package.json")
                    info.size = len(package)
                    archive.addfile(info, io.BytesIO(package))
                    member = tarfile.TarInfo(name)
                    if link:
                        member.type = tarfile.SYMTYPE
                        member.linkname = "/outside/cli.mjs"
                    archive.addfile(member)
                with self.assertRaises(AssertionError):
                    artifacts.validate_workflow_tarball(path, "1.2.3")

    def test_list_requires_matching_schema_version_command_and_documented_metadata(self):
        metadata = {"name": artifacts.WORKFLOW, "summary": "Analyze an issue", "args": "<issue-ref>",
                    "prerequisites": ["Git checkout"], "adaptations": [], "effects": ["read-only"]}
        listing = {"schemaVersion": 1, "cliVersion": "1.2.3", "command": "list", "data": [metadata]}
        self.assertEqual(artifacts.validate_workflow_list(listing, "1.2.3"), metadata)
        for field, invalid in (("schemaVersion", 2), ("cliVersion", "0.0.0"), ("command", "show"),
                               ("data", []), ("data", [metadata, metadata])):
            with self.subTest(field=field):
                broken = dict(listing, **{field: invalid})
                with self.assertRaises(AssertionError):
                    artifacts.validate_workflow_list(broken, "1.2.3")
        for field, invalid in (("effects", "read-only"), ("summary", ""), ("args", None)):
            broken = copy.deepcopy(listing)
            broken["data"][0][field] = invalid
            with self.assertRaises(AssertionError):
                artifacts.validate_workflow_list(broken, "1.2.3")


class ExtensionArtifactTests(unittest.TestCase):
    def valid_extraction(self):
        return {"title": artifacts.ARTICLE_TITLE,
                "markdown": "# " + artifacts.ARTICLE_TITLE + "\n\n" + "\n\n".join(artifacts.ARTICLE_PARAGRAPHS)}

    def test_article_semantics_reject_null_navigation_and_fallbacks(self):
        valid = self.valid_extraction()
        artifacts.validate_extraction(valid)
        artifacts.validate_extraction(dict(valid, markdown="\n\n".join(artifacts.ARTICLE_PARAGRAPHS)))
        broken = [None, {}, {"title": artifacts.ARTICLE_TITLE, "markdown": "Home navigation https://example.test"},
                  dict(valid, title="wrong article"),
                  dict(valid, markdown=valid["markdown"].replace(artifacts.ARTICLE_PARAGRAPHS[2], ""))]
        for result in broken:
            with self.subTest(result=result):
                with self.assertRaises(AssertionError):
                    artifacts.validate_extraction(result)

    def test_browser_marker_decodes_actual_nested_mcp_text_wrappers(self):
        reply = {"status": "completed", "evidence": {"result": self.valid_extraction(), "violations": []}}
        marker = artifacts.BROWSER_MARKER + json.dumps(reply)
        for value in (marker.encode(), json.dumps({"content": [{"type": "text", "text": marker}]}).encode()):
            self.assertEqual(artifacts._browser_result(value), reply)
        with self.assertRaisesRegex(Blocked, "relay unavailable"):
            artifacts._browser_result(b'{"content":[{"text":"No browser is connected"}]}')
        for value in (b"completed without evidence", (artifacts.BROWSER_MARKER + "{bad json}").encode()):
            with self.assertRaises(AssertionError):
                artifacts._browser_result(value)

    def test_browser_failures_external_dependencies_and_timeouts_fail(self):
        evidence = {"result": self.valid_extraction(), "violations": [], "title": artifacts.ARTICLE_TITLE}
        artifacts.validate_browser_evidence({"status": "completed", "evidence": evidence})
        broken = [
            {"status": "failed", "detail": "missing __kryptonExtract"},
            {"status": "failed", "detail": "extraction timeout"},
            {"status": "completed", "evidence": dict(evidence, result=None)},
            {"status": "completed", "evidence": dict(evidence, title="wrong page")},
            {"status": "completed", "evidence": dict(evidence, violations=[
                {"directive": "connect-src", "blocked": "https://runtime-dependency.invalid"},
            ])},
        ]
        for reply in broken:
            with self.subTest(reply=reply):
                with self.assertRaises(AssertionError):
                    artifacts.validate_browser_evidence(reply)

    def test_missing_executable_bridge_blocks_instead_of_claiming_browser_success(self):
        with mock.patch.dict("os.environ", {"KRYPTON_BROWSER_COMMAND": '["missing-browser-bridge"]'}):
            with mock.patch.object(artifacts.shutil, "which", return_value=None):
                with self.assertRaises(Blocked):
                    artifacts._browser_command()
        with mock.patch.dict("os.environ", {"KRYPTON_BROWSER_COMMAND": "not-json"}):
            with self.assertRaisesRegex(AssertionError, "JSON argv"):
                artifacts._browser_command()

    def test_artifact_version_must_match_source_not_just_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / "package.json"
            package.write_text('{"version":"1.2.3"}', encoding="utf-8")
            artifacts.validate_package_source_version(package, "1.2.3")
            with self.assertRaisesRegex(AssertionError, "disagrees with source"):
                artifacts.validate_package_source_version(package, "4.5.6")

    def test_corrupted_cli_json_fails_semantically(self):
        for output in ("not JSON", '{"schemaVersion":1', '{"data":NaN'):
            with self.subTest(output=output):
                with self.assertRaisesRegex(AssertionError, "malformed JSON"):
                    artifacts.parse_cli_json(output)


if __name__ == "__main__":
    unittest.main()
