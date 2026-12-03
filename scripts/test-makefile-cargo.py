#!/usr/bin/env python3
"""Regression checks for stale host-output rejection across Cargo config sources."""

from pathlib import Path
import tempfile
import unittest

from makefile_cargo import _release_dir


class CargoReleaseDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.cwd = self.root / "project with spaces"
        self.cwd.mkdir()
        self.env = {"CARGO_HOME": str(self.root / "cargo-home")}
        self.target = str(self.root / "output with spaces")

    def config(self, directory, text, name="config.toml"):
        directory.mkdir(parents=True, exist_ok=True)
        (directory / name).write_text(text)

    def test_target_directory_with_spaces(self):
        self.config(self.cwd / ".cargo", '[build]\ntarget-dir = "output with spaces"\n')
        self.assertEqual(_release_dir(self.target, self.cwd, self.env), Path(self.target) / "release")

    def test_missing_metadata_rejected(self):
        with self.assertRaisesRegex(ValueError, "target directory"):
            _release_dir("", self.cwd, self.env)

    def test_environment_target_rejected_even_with_stale_host_outputs(self):
        release = Path(self.target) / "release"
        release.mkdir(parents=True)
        (release / "kryptonctl").write_text("stale host binary")
        with self.assertRaisesRegex(ValueError, "CARGO_BUILD_TARGET"):
            _release_dir(self.target, self.cwd, {**self.env, "CARGO_BUILD_TARGET": "aarch64-apple-darwin"})

    def test_explicit_targets_rejected_in_each_config_source(self):
        for directory in (self.cwd / ".cargo", self.root / ".cargo", Path(self.env["CARGO_HOME"])):
            for text in ('[build]\ntarget = "aarch64-apple-darwin"\n',
                         'build."target" = ["aarch64-apple-darwin"]\n'):
                with self.subTest(directory=directory, text=text):
                    self.config(directory, text)
                    with self.assertRaisesRegex(ValueError, "explicit Cargo build target"):
                        _release_dir(self.target, self.cwd, self.env)
                    (directory / "config.toml").unlink()

    def test_legacy_config_takes_precedence(self):
        directory = self.cwd / ".cargo"
        self.config(directory, '[build]\ntarget = "aarch64-apple-darwin"\n')
        self.config(directory, '[build]\ntarget-dir = "output"\n', name="config")
        self.assertEqual(_release_dir(self.target, self.cwd, self.env), Path(self.target) / "release")
        self.config(directory, '[build]\ntarget = "aarch64-apple-darwin"\n', name="config")
        with self.assertRaisesRegex(ValueError, "explicit Cargo build target"):
            _release_dir(self.target, self.cwd, self.env)

    def test_invalid_config_fails_closed(self):
        self.config(self.cwd / ".cargo", "[build\n")
        with self.assertRaises(ValueError):
            _release_dir(self.target, self.cwd, self.env)


if __name__ == "__main__":
    unittest.main()
