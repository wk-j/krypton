#!/usr/bin/env python3
"""Resolve host release output; reject explicit Cargo targets before mutation."""

from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import sys
import tomllib


def _release_dir(target_dir: str, cwd: Path, environ: Mapping[str, str]) -> Path:
    if not target_dir:
        raise ValueError("could not detect the Cargo target directory")
    if "CARGO_BUILD_TARGET" in environ:
        raise ValueError("explicit Cargo build target is unsupported; unset CARGO_BUILD_TARGET")

    cargo_home = Path(environ.get("CARGO_HOME", str(Path.home() / ".cargo")))
    config_dirs = [directory / ".cargo" for directory in (cwd, *cwd.parents)]
    config_dirs.append(cargo_home)
    for directory in config_dirs:
        # Cargo prefers the legacy file when both names exist.
        config = directory / "config"
        if not config.is_file():
            config = directory / "config.toml"
        if not config.is_file():
            continue
        with config.open("rb") as stream:
            settings = tomllib.load(stream)
        if "target" in settings.get("build", {}):
            raise ValueError(f"explicit Cargo build target in {config} is unsupported; remove build.target")
    return Path(target_dir) / "release"


def main() -> int:
    try:
        if len(sys.argv) != 2:
            raise ValueError("usage: makefile_cargo.py <Cargo target directory>")
        print(_release_dir(sys.argv[1], Path.cwd(), os.environ))
    except (OSError, ValueError) as error:
        print(f"Cargo release directory: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
