#!/usr/bin/env python3
"""Run bounded, outcome-based Makefile checks; never build production artifacts."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile

from makefile_verifier import Context, file_digest, source_fingerprint, write_report


CHECK_KEYS = (
    "cargo-paths", "install-roundtrip", "install-failures", "deletion-boundaries",
    "parallel-and-phony", "failure-propagation", "native-artifacts", "workflow-package", "extension-artifact",
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=(*CHECK_KEYS, "fingerprint"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--report", type=Path)
    parser.add_argument("--artifacts", type=Path,
                        default=Path(os.environ.get("KRYPTON_ATTEST_ARTIFACTS", ".attest/artifacts.json")))
    parser.add_argument("--asset", action="append", type=Path, default=[],
                        help="fingerprint: also print the digest of a produced file or app tree")
    args = parser.parse_args()
    if args.check == "fingerprint":
        print(json.dumps({"sourceFingerprint": source_fingerprint(args.root),
                          "artifacts": {str(path): file_digest(path) for path in args.asset}}, indent=2))
        return 0

    import makefile_artifacts
    import makefile_recipes

    check = {**makefile_recipes.CHECKS, **makefile_artifacts.CHECKS}[args.check]
    report = (args.report or args.root / ".attest" / "reports" / f"{args.check}.xml").resolve()
    with tempfile.TemporaryDirectory(prefix="krypton-makefile-") as temporary:
        ctx = Context(args.root, Path(temporary), args.artifacts)
        ctx.note("sourceFingerprint", source_fingerprint(args.root))
        ctx.note("evidenceScope", "real-artifact-smoke" if args.check in makefile_artifacts.CHECKS else "isolated-recipe-fixtures")
        # Versions are supporting provenance, not standalone passing test cases.
        def execute() -> None:
            versions: dict[str, object] = {}
            for tool in ("make", "cargo", "rustc", "node", "npm"):
                executable = shutil.which(tool)
                if executable is None:
                    versions[tool] = "unavailable"
                    continue
                result = ctx.run([executable, "--version"], cwd=ctx.work, timeout=5)
                versions[tool] = {"exitCode": result.returncode,
                                  "stdout": result.stdout.decode("utf-8", errors="replace").strip(),
                                  "stderr": result.stderr.decode("utf-8", errors="replace").strip()}
            ctx.note("toolVersions", versions)
            check(ctx)

        try:
            execute()
        except Exception as error:
            def record_failure() -> None:
                raise error
            ctx.case("required-check-setup", record_failure)
        summary = write_report(ctx, args.check, report)
    print(json.dumps(summary))
    return {"passed": 0, "failed": 1, "blocked": 2}[summary["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
