"""Populate a new disposable registry with generated images for the AG smoke."""

import sys
from pathlib import Path

# The caller sets YCI as the working directory.
sys.path.insert(0, str(Path.cwd()))

from scripts.fan_card_paths import resolve_workspace_paths
from scripts.fan_card_reviewer_v2 import ReviewerV2Service
from scripts.image_registry.db import initialize_registry
from tests.test_fan_card_review_bridge import add_cutouts
from tests.test_fan_card_step7a import image_bytes

root, mode = Path(sys.argv[1]), sys.argv[2]
if root.exists() or mode not in ("mixed", "reject"):
    raise RuntimeError("A new disposable workspace is required")
workspace = resolve_workspace_paths(root, layout="structured")
workspace.ensure_dirs()
initialize_registry(workspace.image_registry_path)
add_cutouts(workspace, *("red", "green", "blue", "yellow") if mode == "mixed" else ("white",))
if mode == "mixed":
    review = ReviewerV2Service(workspace.image_registry_path, workspace.root)
    skip_export = review.get_queue(filter_mode="pending_new")["items"][0]
    review.submit_review(dict(asset_id=skip_export["asset_id"],
                              expected_content_sha256=skip_export["content_sha256"],
                              expected_review_id=None, decision="keep"))
    (workspace.root / "staging/review-v2/unregistered.webp").write_bytes(image_bytes("white", format="WEBP"))
