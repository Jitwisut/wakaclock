#!/usr/bin/env python3
"""Fail when tracked files break the size and naming rules in .context/repo-hygiene.md."""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MB = 1_000_000
REVIEW_BYTES = 1 * MB
MAX_BYTES = 5 * MB

# Tracked files between 1 MB and 5 MB that were reviewed. Add a path only with a reason in the PR.
REVIEWED_LARGE = {
    "apps/desktop/src-tauri/icons/icon.icns",
    "frontend/app/.storybook/languages/en.ts",
    "frontend/app/.storybook/languages/ja.ts",
    "frontend/app/package-lock.json",
    "frontend/app/public/atoaxis-ai-coding-3d.png",
    "frontend/app/public/atoaxis-ai-cost-3d.png",
    "frontend/app/public/atoaxis-analytics-3d.png",
    "frontend/app/public/atoaxis-coding-workspace-3d.png",
    "frontend/app/public/atoaxis-integrations-3d.png",
    "frontend/app/public/atoaxis-logo.png",
    "frontend/app/public/atoaxis-teams-3d.png",
    "frontend/app/public/media/atoaxis-tour.mp4",
}
FORBIDDEN_TYPES = re.compile(r"\.(db|sqlite3?|dump|vsix|zip|tar|gz|tgz|log|pyc)$", re.IGNORECASE)
VERSIONED_COPY = re.compile(r"([_-](old|backup|bak|test2)| copy( \d+)?|\.(bak|orig))(\.|$)", re.IGNORECASE)


def find_problems(files):
    """Return one message per broken rule for (path, size) pairs."""
    problems = []
    for path, size in files:
        name = path.rsplit("/", 1)[-1]
        if size > MAX_BYTES:
            problems.append(f"{path}: {size / MB:.1f} MB is over the 5 MB limit")
        elif size > REVIEW_BYTES and path not in REVIEWED_LARGE:
            problems.append(f"{path}: {size / MB:.1f} MB needs review (REVIEWED_LARGE)")
        if FORBIDDEN_TYPES.search(name):
            problems.append(f"{path}: databases, archives, packages and logs stay out of Git")
        if VERSIONED_COPY.search(name):
            problems.append(f"{path}: versioned or backup copy; Git keeps history")
    return problems


def tracked_files():
    output = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True).stdout
    for raw in output.split(b"\0"):
        path = ROOT / raw.decode()
        if raw and path.is_file() and not path.is_symlink():
            yield raw.decode(), path.stat().st_size


def main():
    problems = find_problems(tracked_files())
    for problem in problems:
        print(problem, file=sys.stderr)
    print(f"repo hygiene: {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
