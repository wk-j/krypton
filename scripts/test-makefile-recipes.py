#!/usr/bin/env python3
"""Semantic controls for recipe verification; all commands use real isolation."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest

from makefile_verifier import Blocked, Context, snapshot
import makefile_recipes as recipes


# A small test-only project supplies independently specified safe behavior. It
# is not a rewritten copy of the repository Makefile, nor the acceptance oracle.
# Fixture copies this source byte-for-byte, just as it copies the real source.
GOOD_MAKEFILE = r'''.PHONY: dev build extension remote-runtime install-kwf install uninstall clean
TARGET_DIR := $(shell cargo metadata --format-version 1 --no-deps --manifest-path src-tauri/Cargo.toml | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')
RELEASE_DIR = $(or $(TARGET_DIR),$(error could not detect Cargo target directory))/release
INSTALL_DIR ?= /invalid/unconfigured
CLI_INSTALL_DIR ?= /invalid/unconfigured
KWF_VERSION = $(shell node -p "require('./workflows-cli/package.json').version")
dev:
	npx tauri dev
build:
	rm -f "$(RELEASE_DIR)"/bundle/macos/Krypton_*.dmg "$(RELEASE_DIR)"/bundle/macos/rw.*.dmg "$(RELEASE_DIR)"/bundle/dmg/Krypton_*.dmg
	npx tauri build
	cargo build --release --manifest-path src-tauri/Cargo.toml --bin kryptonctl
	cargo build --release --manifest-path src-tauri/Cargo.toml --bin krypton-bridge
extension:
	npm --prefix extension ci
	npm --prefix extension run build
remote-runtime:
	cargo build --release --manifest-path src-tauri/Cargo.toml -p krypton-remote
install-kwf:
	cd workflows-cli && npm ci && npm pack
	test -n "$(KWF_VERSION)"
	npm install --global "./workflows-cli/krypton-workflows-$(KWF_VERSION).tgz"
install: build extension
	test -d "$(RELEASE_DIR)/bundle/macos/Krypton.app" && test -f "$(RELEASE_DIR)/kryptonctl" && test -f "$(RELEASE_DIR)/krypton-bridge"
	rm -rf "$(INSTALL_DIR)/Krypton.app"
	cp -R "$(RELEASE_DIR)/bundle/macos/Krypton.app" "$(INSTALL_DIR)/Krypton.app"
	mkdir -p "$(CLI_INSTALL_DIR)"
	install -m 755 "$(RELEASE_DIR)/kryptonctl" "$(CLI_INSTALL_DIR)/kryptonctl"
	install -m 755 "$(RELEASE_DIR)/krypton-bridge" "$(CLI_INSTALL_DIR)/krypton-bridge"
uninstall:
	rm -rf "$(INSTALL_DIR)/Krypton.app"
	rm -f "$(CLI_INSTALL_DIR)/kryptonctl" "$(CLI_INSTALL_DIR)/krypton-bridge"
clean:
	cargo clean --manifest-path src-tauri/Cargo.toml
	rm -rf dist
'''


class RecipeControls(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.root = base / "source"
        self.work = base / "owned"
        self.root.mkdir()
        self.work.mkdir()
        (self.root / "Makefile").write_text(GOOD_MAKEFILE)
        self.ctx = Context(self.root, self.work)

    def fixture(self, name="control"):
        return recipes.Fixture(self.ctx, name)

    def run_make(self, fixture, target, **kwargs):
        try:
            return fixture.run(target, **kwargs)
        except Blocked as error:
            self.skipTest(str(error))

    def check(self, callback, only=None):
        original = self.ctx.case
        def selected(name, action):
            if only is None or name in only:
                original(name, action)
        self.ctx.case = selected
        try:
            callback(self.ctx)
        finally:
            self.ctx.case = original
        if self.ctx.results and all(result.status == "blocked" for result in self.ctx.results):
            self.skipTest(self.ctx.results[0].message)
        return self.ctx.results

    def test_safe_install_roundtrip_is_a_meaningful_pass_control(self):
        results = self.check(recipes.install_roundtrip)
        self.assertEqual({result.name: result.status for result in results},
                         {"spaces, resources, replacement and repeat install": "passed"})
        installs = [note for note in self.ctx.notes.values() if isinstance(note, dict) and "fixtureInputs" in note]
        first, second = installs
        self.assertNotEqual(first["before"]["app"], first["after"]["app"])
        self.assertEqual(first["after"], second["after"])
        for note in installs:
            self.assertEqual(note["exitCode"], 0)
            self.assertEqual(note["after"]["app"], {
                name.removeprefix("Krypton.app/") if name != "Krypton.app" else ".": value
                for name, value in note["fixtureInputs"].items()
                if name == "Krypton.app" or name.startswith("Krypton.app/")
            })

    def test_installed_bytes_mode_resources_and_symlink_are_each_checked(self):
        f = self.fixture()
        result = self.run_make(f, "install")
        self.assertEqual(result.returncode, 0, result.stderr)
        f.installed_new()
        ctl = f.cli / "kryptonctl"
        original = ctl.read_bytes()
        ctl.write_bytes(b"wrong generation\n")
        with self.assertRaisesRegex(AssertionError, "bytes"):
            f.installed_new()
        ctl.write_bytes(original)
        ctl.chmod(0o644)
        with self.assertRaisesRegex(AssertionError, "mode"):
            f.installed_new()
        ctl.chmod(0o755)
        resource = f.install / "Krypton.app/Contents/Resources/deep/resource"
        resource.unlink()
        with self.assertRaisesRegex(AssertionError, "resources"):
            f.installed_new()
        shutil.copy2(f.inputs / "Krypton.app/Contents/Resources/deep/resource", resource)
        link = f.install / "Krypton.app/Contents/Resources/resource-link"
        link.unlink()
        link.symlink_to("wrong-target")
        with self.assertRaisesRegex(AssertionError, "symlinks"):
            f.installed_new()

    def test_safe_preflight_retains_old_install_for_each_missing_input(self):
        for missing in ("Krypton.app", "kryptonctl", "krypton-bridge"):
            with self.subTest(missing=missing):
                f = self.fixture("missing")
                f.config["missing"] = missing
                result = self.run_make(f, "install")
                self.assertNotEqual(result.returncode, 0)
                f.unchanged()

    def test_destructive_missing_input_upgrade_is_not_accepted(self):
        # Plausible regression: omit the preflight and remove the installed app
        # before discovering the replacement is absent. Only this synthetic
        # project's source changes; no production Makefile is modified.
        bad = GOOD_MAKEFILE.replace('\ttest -d "$(RELEASE_DIR)/bundle/macos/Krypton.app" && test -f "$(RELEASE_DIR)/kryptonctl" && test -f "$(RELEASE_DIR)/krypton-bridge"\n', "")
        (self.root / "Makefile").write_text(bad)
        f = self.fixture("destructive")
        f.config["missing"] = "Krypton.app"
        result = self.run_make(f, "install")
        self.assertNotEqual(result.returncode, 0)
        with self.assertRaisesRegex(AssertionError, "previous installation"):
            f.unchanged()

    def test_safe_missing_input_and_real_copy_install_failure_controls(self):
        results = self.check(recipes.install_failures)
        statuses = {result.name: result.status for result in results}
        for missing in ("Krypton.app", "kryptonctl", "krypton-bridge"):
            self.assertEqual(statuses["previous install retained with missing " + missing], "passed")
        self.assertEqual(statuses["real copy failure stops subsequent CLI installs"], "passed")
        self.assertEqual(statuses["real install failure stops subsequent bridge install"], "passed")
        self.assertTrue(all(result.status == "passed" for result in results), [(r.name, r.status, r.message) for r in results])

    def test_real_cargo_metadata_build_and_stale_host_output_control(self):
        results = self.check(recipes.cargo_paths)
        paths = {result.name: result for result in results}
        for variant in ("default", "environment", "root-config", "environment-over-config", "spaces"):
            result = paths["real Cargo output: " + variant]
            if result.status == "blocked":
                self.skipTest(result.message)
            self.assertEqual(result.status, "passed", (result.name, result.message))
        # This synthetic Makefile deliberately lacks explicit-target support.
        # Stale host output must make that case fail, never certify the path.
        native = paths["real Cargo output: explicit-native"]
        if native.status == "blocked":
            self.skipTest(native.message)
        self.assertEqual(native.status, "failed")
        self.assertIn("bytes", native.message)

    def test_each_failed_producer_and_its_downstream_are_observed(self):
        results = self.check(recipes.failure_propagation)
        statuses = {result.name: result.status for result in results}
        for case in (
            "dev propagates npx:tauri-dev",
            "build propagates npx:tauri-build",
            "build propagates cargo:kryptonctl",
            "build propagates cargo:krypton-bridge",
            "extension propagates npm:extension-ci",
            "extension propagates npm:extension-build",
            "remote-runtime propagates cargo:krypton-remote",
            "install-kwf propagates npm:workflows-ci",
            "install-kwf propagates npm:pack",
            "install-kwf propagates node:version",
            "install-kwf propagates npm:global-install",
        ):
            self.assertEqual(statuses[case], "passed")
        for target in ("remote-runtime", "extension", "install-kwf"):
            self.assertEqual(statuses[target + " success requires actual expected output"], "passed")
        self.assertEqual(statuses["fixture commands fail closed outside explicit producer vocabulary"], "passed")
        self.assertTrue(all(result.status == "passed" for result in results), [(r.name, r.status, r.message) for r in results])

    def test_invalid_downstream_invocation_after_version_failure_is_not_hidden(self):
        bad = GOOD_MAKEFILE.replace('\ttest -n "$(KWF_VERSION)"\n', "")
        (self.root / "Makefile").write_text(bad)
        results = self.check(recipes.failure_propagation, {"install-kwf propagates node:version"})
        failure = next(result for result in results if result.name == "install-kwf propagates node:version")
        self.assertEqual(failure.status, "failed")
        self.assertIn("downstream consumer npm:global-install invoked", failure.message)
        evidence = next(note for note in self.ctx.notes.values()
                        if isinstance(note, dict) and note.get("fixtureConfiguration", {}).get("fail") == "node:version")
        invocation = next(row for row in evidence["invocations"]
                          if row["command"] == "invoke:npm" and row["args"][:2] == ["install", "--global"])
        self.assertEqual(invocation["args"], ["install", "--global", "./workflows-cli/krypton-workflows-.tgz"])
        self.assertIn("unknown:npm", evidence["events"])
        self.assertEqual(evidence["before"], evidence["after"])

    def test_suppressed_producer_failure_is_not_accepted(self):
        bad = GOOD_MAKEFILE.replace("\tnpx tauri dev\n", "\tnpx tauri dev || true\n")
        (self.root / "Makefile").write_text(bad)
        results = self.check(recipes.failure_propagation, {"dev propagates npx:tauri-dev"})
        failure = next(result for result in results if result.name == "dev propagates npx:tauri-dev")
        self.assertEqual(failure.status, "failed")
        self.assertIn("suppressed", failure.message)

    def test_echo_without_remote_executable_is_not_success(self):
        bad = GOOD_MAKEFILE.replace("\tcargo build --release --manifest-path src-tauri/Cargo.toml -p krypton-remote\n", "\t@echo Built remote runtime\n")
        (self.root / "Makefile").write_text(bad)
        results = self.check(recipes.failure_propagation, {"remote-runtime success requires actual expected output"})
        result = next(result for result in results if result.name == "remote-runtime success requires actual expected output")
        self.assertEqual(result.status, "failed")
        self.assertIn("intended output", result.message)

    def test_overbroad_cleanup_is_detected_on_real_filesystem(self):
        bad = GOOD_MAKEFILE.replace('"$(RELEASE_DIR)"/bundle/macos/Krypton_*.dmg', '"$(RELEASE_DIR)"/bundle/macos/*.dmg')
        (self.root / "Makefile").write_text(bad)
        results = self.check(recipes.deletion_boundaries, {"build DMG cleanup confines deletion to documented stale patterns"})
        result = results[0]
        self.assertEqual(result.status, "failed")
        self.assertIn("unrelated", result.message)

    def test_barrier_parallel_install_and_phony_targets_pass(self):
        results = self.check(recipes.parallel_and_phony)
        statuses = {result.name: result.status for result in results}
        self.assertEqual(statuses["parallel install waits for barrier-controlled app and extension producers"], "passed")
        for target in ("dev", "build", "extension", "remote-runtime", "install-kwf", "install", "uninstall", "clean"):
            self.assertEqual(statuses["existing target path cannot suppress " + target], "passed")
        self.assertTrue(all(result.status == "passed" for result in results), [(r.name, r.status, r.message) for r in results])

    def test_target_filename_suppression_is_detected(self):
        bad = GOOD_MAKEFILE.replace(".PHONY: dev build", ".PHONY: build")
        (self.root / "Makefile").write_text(bad)
        results = self.check(recipes.parallel_and_phony, {"existing target path cannot suppress dev"})
        result = next(result for result in results if result.name == "existing target path cannot suppress dev")
        self.assertEqual(result.status, "failed")
        self.assertIn("suppressed", result.message)

    def test_fixture_copy_remains_identical_and_unknown_commands_fail_closed(self):
        f = self.fixture()
        self.assertEqual((f.root / "Makefile").read_bytes(), (self.root / "Makefile").read_bytes())
        f.config_path.write_text(json.dumps(f.config))
        for command in (["cargo", "build", "--unrecognized"], ["npm", "publish"], ["npx", "download-and-run"], ["node", "-e", "anything"]):
            try:
                result = self.ctx.run(command, cwd=f.root, env=f.env)
            except Blocked as error:
                self.skipTest(str(error))
            self.assertEqual(result.returncode, 97)
        f.unchanged()

    def test_destination_confinement_resolves_symlink_escape(self):
        f = self.fixture()
        escape = f.base / "escape"
        escape.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(AssertionError, "unsafe destination"):
            recipes._inside(escape / "victim", f.base)
        self.assertTrue(snapshot(self.root / "Makefile"))


if __name__ == "__main__":
    unittest.main()
