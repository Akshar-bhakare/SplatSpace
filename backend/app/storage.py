import re
import shutil
from pathlib import Path
from fastapi import HTTPException
from .config import PROJECTS_DIR

SAFE_FILENAME_RE = re.compile(r"[^a-zA-Z0-9._-]")

def sanitize_filename(name: str) -> str:
    base = Path(name).name
    cleaned = SAFE_FILENAME_RE.sub("_", base)
    return cleaned or "file"

def get_project_dir(project_id: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", project_id):
        raise HTTPException(status_code=400, detail="Invalid project ID")
    p = (PROJECTS_DIR / f"project_{project_id}").resolve()
    if not str(p).startswith(str(PROJECTS_DIR.resolve())):
        raise HTTPException(status_code=400, detail="Path traversal blocked")
    return p

def ensure_project_dirs(project_id: str) -> dict:
    root = get_project_dir(project_id)
    dirs = {
        "root": root,
        "source_images": root / "source" / "images",
        "source_videos": root / "source" / "videos",
        "thumbnails": root / "source" / "thumbnails",
        "dataset_images": root / "dataset" / "images",
        "dataset_analysis": root / "dataset" / "analysis",
        "colmap": root / "colmap",
        "colmap_sparse": root / "colmap" / "sparse",
        "training_checkpoints": root / "training" / "checkpoints",
        "training_logs": root / "training" / "logs",
        "output_original": root / "output" / "original",
        "output_edited": root / "output" / "edited",
        "output_exports": root / "output" / "exports",
        "renders": root / "renders",
    }
    for d in dirs.values():
        d.mkdir(parents=True, exist_ok=True)
    return dirs

def delete_project_dir(project_id: str) -> None:
    root = get_project_dir(project_id)
    if root.exists():
        shutil.rmtree(root, ignore_errors=True)

def windows_to_wsl_path(win_path: Path) -> str:
    p = str(win_path.resolve())
    if len(p) >= 2 and p[1] == ":":
        drive = p[0].lower()
        rest = p[2:].replace("\\", "/")
        return f"/mnt/{drive}{rest}"
    return p.replace("\\", "/")
