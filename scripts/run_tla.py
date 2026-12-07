#!/usr/bin/env python3
"""
TLA+ Model Checking runner pinned to immutable tla2tools-v1.7.4.jar.

Resolves JAR path in order:
  1. $TLA2TOOLS_JAR
  2. $HOME/.local/share/tla/tla2tools-v1.7.4.jar
  3. /usr/local/share/tla/tla2tools-v1.7.4.jar

Verifies SHA-256 before invoking TLC, checks 0 dead actions on every *_Fixed.cfg,
and verifies exit code 12 + exact expected non-TypeOK violated invariant on every *_Buggy*.cfg.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

EXPECTED_JAR_SHA256 = (
    "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
)
REPO_ROOT = Path(__file__).resolve().parent.parent
TLA_DIR = REPO_ROOT / "formal" / "tla"


@dataclass(frozen=True)
class TlaCheckCase:
    spec: str
    cfg: str
    expect_rc: int
    expected_violated_invariant: str | None = None
    expected_actions: tuple[str, ...] = ()


CASES: tuple[TlaCheckCase, ...] = (
    # Spec 1: GameRoundBijection
    TlaCheckCase(
        spec="GameRoundBijection.tla",
        cfg="GameRoundBijection_Fixed.cfg",
        expect_rc=0,
        expected_actions=(
            "StartGame",
            "LoadRound",
            "AssignSlot",
            "ReplacePerson",
            "CompleteRound",
            "EndGame",
            "ResetGame",
        ),
    ),
    TlaCheckCase(
        spec="GameRoundBijection.tla",
        cfg="GameRoundBijection_BuggyDuplicatePerson.cfg",
        expect_rc=12,
        expected_violated_invariant="OneSlotPerPerson",
    ),
    TlaCheckCase(
        spec="GameRoundBijection.tla",
        cfg="GameRoundBijection_BuggyStaleReplace.cfg",
        expect_rc=12,
        expected_violated_invariant="NoStaleAssignments",
    ),
    TlaCheckCase(
        spec="GameRoundBijection.tla",
        cfg="GameRoundBijection_BuggyIncompleteAdvance.cfg",
        expect_rc=12,
        expected_violated_invariant="CommittedRoundsValidBijection",
    ),
    TlaCheckCase(
        spec="GameRoundBijection.tla",
        cfg="GameRoundBijection_BuggyOverwriteActiveRound.cfg",
        expect_rc=12,
        expected_violated_invariant="NoUncommittedRoundOverwrite",
    ),
    # Spec 2: ImageRefetchAndDbInit
    TlaCheckCase(
        spec="ImageRefetchAndDbInit.tla",
        cfg="ImageRefetchAndDbInit_Fixed.cfg",
        expect_rc=0,
        expected_actions=(
            "DbStartOrJoin",
            "DbReset",
            "DbSeedCommit",
            "DbSeedFail",
            "StartImageFetch",
            "SwitchPersonAndFetch",
            "ImageResponseSuccess",
            "ImageResponseError",
            "CancelImageFetch",
        ),
    ),
    TlaCheckCase(
        spec="ImageRefetchAndDbInit.tla",
        cfg="ImageRefetchAndDbInit_BuggyConcurrentSeed.cfg",
        expect_rc=12,
        expected_violated_invariant="SingleFlightSeedInvariant",
    ),
    TlaCheckCase(
        spec="ImageRefetchAndDbInit.tla",
        cfg="ImageRefetchAndDbInit_BuggyDbResetRace.cfg",
        expect_rc=12,
        expected_violated_invariant="DbResetEpochSafety",
    ),
    TlaCheckCase(
        spec="ImageRefetchAndDbInit.tla",
        cfg="ImageRefetchAndDbInit_BuggyStaleImageClobber.cfg",
        expect_rc=12,
        expected_violated_invariant="DisplayedImageMatchesActivePerson",
    ),
    TlaCheckCase(
        spec="ImageRefetchAndDbInit.tla",
        cfg="ImageRefetchAndDbInit_BuggyStuckLoading.cfg",
        expect_rc=12,
        expected_violated_invariant="NoStuckLoadingWithoutLiveRequest",
    ),
)


def resolve_tla_jar() -> Path:
    candidates: list[Path] = []
    env_jar = os.environ.get("TLA2TOOLS_JAR")
    if env_jar:
        candidates.append(Path(env_jar))
    candidates.append(
        Path.home() / ".local" / "share" / "tla" / "tla2tools-v1.7.4.jar"
    )
    candidates.append(Path("/usr/local/share/tla/tla2tools-v1.7.4.jar"))

    for path in candidates:
        if path.is_file():
            return path

    searched = ", ".join(str(p) for p in candidates)
    raise FileNotFoundError(
        f"tla2tools-v1.7.4.jar not found. Searched: {searched}"
    )


def verify_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != EXPECTED_JAR_SHA256:
        raise RuntimeError(
            f"SHA-256 mismatch for {path}: expected {EXPECTED_JAR_SHA256}, got {actual}"
        )
    return actual


def parse_action_coverage(output: str) -> dict[str, int]:
    """Parse TLC -coverage 1 action invocation counts."""
    counts: dict[str, int] = {}
    # Example TLC v1.7.4 line:
    # <AssignSlot line 69, col 3 to line 82, col 58 of module GameRoundBijection>: 123:456
    pattern = re.compile(r"^<([A-Za-z0-9_]+)\s+line\s+\d+.*?>:\s+(\d+)(?::(\d+))?")
    for line in output.splitlines():
        m = pattern.match(line.strip())
        if m:
            action_name = m.group(1)
            # In TLC v1.7.4, format is "<distinct>:<total>" or single "<total>"
            distinct_or_total = int(m.group(2))
            total = int(m.group(3)) if m.group(3) is not None else distinct_or_total
            counts[action_name] = counts.get(action_name, 0) + total
    return counts


def parse_state_counts(output: str) -> tuple[int | None, int | None]:
    m = re.search(
        r"(\d+)\s+states generated,\s+(\d+)\s+distinct states found", output
    )
    if m:
        return int(m.group(1)), int(m.group(2))
    return None, None


def run_case(jar_path: Path, case: TlaCheckCase) -> tuple[bool, str]:
    spec_path = TLA_DIR / case.spec
    cfg_path = TLA_DIR / case.cfg
    if not spec_path.is_file() or not cfg_path.is_file():
        return False, f"Missing spec/cfg: {spec_path} / {cfg_path}"

    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="tlc-states-") as metadir:
        cmd = [
            "java",
            "-XX:+UseParallelGC",
            "-cp",
            str(jar_path),
            "tlc2.TLC",
            "-deadlock",
            "-workers",
            "auto",
            "-metadir",
            metadir,
            "-config",
            str(cfg_path),
        ]
        if case.expect_rc == 0:
            cmd.extend(["-coverage", "1"])
        cmd.append(str(spec_path))

        proc = subprocess.run(
            cmd,
            cwd=str(TLA_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )

    elapsed = time.monotonic() - t0
    output = proc.stdout
    generated, distinct = parse_state_counts(output)

    if proc.returncode != case.expect_rc:
        tail = "\n".join(output.splitlines()[-25:])
        return (
            False,
            f"FAIL {case.cfg}: expected rc={case.expect_rc}, got rc={proc.returncode} ({elapsed:.2f}s)\n{tail}",
        )

    if case.expect_rc == 0:
        coverage = parse_action_coverage(output)
        dead_actions = [
            act for act in case.expected_actions if coverage.get(act, 0) == 0
        ]
        if dead_actions:
            return (
                False,
                f"FAIL {case.cfg}: dead actions detected (0 executions): {dead_actions}\nCoverage map: {coverage}",
            )
        return (
            True,
            f"PASS {case.cfg}: rc=0, {generated} states ({distinct} distinct), "
            f"{len(case.expected_actions)}/{len(case.expected_actions)} actions live, 0 dead ({elapsed:.2f}s)",
        )

    # Buggy model assertion: must fail with rc=12 on the exact expected non-TypeOK invariant
    expected_inv = case.expected_violated_invariant
    assert expected_inv is not None and expected_inv != "TypeOK"
    inv_match = re.search(r"Error:\s+Invariant\s+([A-Za-z0-9_]+)\s+is violated\.", output)
    actual_inv = inv_match.group(1) if inv_match else None
    if actual_inv != expected_inv:
        tail = "\n".join(output.splitlines()[-25:])
        return (
            False,
            f"FAIL {case.cfg}: expected violated invariant '{expected_inv}', got '{actual_inv}'\n{tail}",
        )

    return (
        True,
        f"PASS {case.cfg}: rc=12 caught expected invariant '{actual_inv}' "
        f"({generated} states, {distinct} distinct, {elapsed:.2f}s)",
    )


def main() -> int:
    jar_path = resolve_tla_jar()
    sha = verify_sha256(jar_path)
    print(f"TLC JAR: {jar_path} (SHA256 verified: {sha[:16]}...)")

    all_ok = True
    t_start = time.monotonic()
    for case in CASES:
        ok, summary = run_case(jar_path, case)
        print(summary)
        if not ok:
            all_ok = False

    total_elapsed = time.monotonic() - t_start
    if not all_ok:
        print(f"TLA+ suite FAILED in {total_elapsed:.2f}s", file=sys.stderr)
        return 1

    print(
        f"TLA+ suite PASSED: {len(CASES)}/{len(CASES)} model checks verified in {total_elapsed:.2f}s."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
