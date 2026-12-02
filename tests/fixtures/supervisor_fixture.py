"""Synthetic bridge around current mirrored supervisor code; never operational."""
from __future__ import annotations

import contextlib
import json
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch


def main():
    directory, mode, label = sys.argv[1:]
    root = Path(directory).resolve()
    if (root.parent != Path(tempfile.gettempdir()).resolve()
            or not root.name.startswith("fanryval-05b-process-")
            or not (root / ".phase05b-fixture").is_file()):
        raise RuntimeError("Only captured isolated fixtures may execute")
    sys.path.insert(0, str(root))
    import weekly_sync
    from supervisor_claim import ExecutionClaim

    if mode == "abandon":
        claim = ExecutionClaim(root / "weekly_sync_state")
        claim.acquire("abandoned-fixture", weekly_sync.iso_week_id(), "full")
        claim.close()
        print(json.dumps({"fixture": "abandoned"}))
        return 0
    runner = weekly_sync.WeeklySyncRunner(root, master_directory=root / "music/master_done/done",
                                          backup_directory=root / "backups")
    runner.download_script = root / "synthetic_child.py"
    arguments = ["weekly_sync.py"]
    if mode == "status":
        arguments += ["--status-json"]
    else:
        (root / "ready" / label).touch()
        deadline = time.monotonic() + 25
        while not (root / "start").exists():
            if time.monotonic() > deadline:
                raise RuntimeError("Synthetic start barrier timeout")
            time.sleep(0.01)
        if mode != "manual":
            arguments += ["--launch-json"]
        if mode == "partial":
            arguments += ["--batch", "7"]
    with patch.object(weekly_sync, "WeeklySyncRunner", return_value=runner), patch.object(
            weekly_sync, "STATE_DIRECTORY", root / "weekly_sync_state"), patch.object(sys, "argv", arguments):
        if mode != "manual":
            return weekly_sync.main()
        with contextlib.redirect_stdout(sys.stderr):
            code = weekly_sync.main()
        print(json.dumps(runner.launch_result))
        return code


if __name__ == "__main__":
    raise SystemExit(main())
