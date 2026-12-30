"""Deployment files the app depends on but no local run exercises."""

import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_the_aws_role_covers_every_storage_folder():
    """Storage is a local folder in tests, so a folder missing from the role
    only fails in production, as a 500 on upload."""
    used = {
        prefix
        for f in (ROOT / "app").rglob("*.py")
        for prefix in re.findall(r"storage\.put\([^)]*(?:\([^)]*\)[^)]*)*prefix=\"(\w+)\"", f.read_text())
    }
    assert {"lifecycle", "imported", "uploaded"} <= used
    role = json.loads((ROOT / "infra" / "iam-task-role.json").read_text())
    granted = {
        r.split("/")[1]
        for s in role["Statement"]
        if "s3:PutObject" in s["Action"]
        for r in s["Resource"]
    }
    assert used <= granted


def _boot(tmp_path, *args):
    for name in ("alembic", "uvicorn"):
        stub = tmp_path / name
        stub.write_text(f"#!/bin/sh\necho ran-{name}\n")
        stub.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}"}
    return subprocess.run(
        ["sh", str(ROOT / "entrypoint.sh"), *args], env=env, capture_output=True, text=True, timeout=30
    ).stdout


def test_a_scheduled_job_runs_its_command_instead_of_the_api(tmp_path):
    out = _boot(tmp_path, "echo", "ran-import")
    assert "ran-alembic" in out and "ran-import" in out and "ran-uvicorn" not in out


def test_no_command_starts_the_api(tmp_path):
    assert "ran-uvicorn" in _boot(tmp_path)
