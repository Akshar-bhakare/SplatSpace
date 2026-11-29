import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent.parent
BACKEND_DIR = BASE_DIR / "backend"
STORAGE_DIR = BASE_DIR / "storage"
PROJECTS_DIR = STORAGE_DIR / "projects"
DB_PATH = STORAGE_DIR / "splatspace.db"
SUPERSPLAT_DIR = BASE_DIR / "supersplat"

STORAGE_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)

SECRET_KEY_FILE = STORAGE_DIR / ".secret_key"
if os.environ.get("SPLATSPACE_SECRET_KEY"):
    SECRET_KEY = os.environ["SPLATSPACE_SECRET_KEY"]
elif SECRET_KEY_FILE.exists():
    SECRET_KEY = SECRET_KEY_FILE.read_text().strip()
else:
    SECRET_KEY = secrets.token_urlsafe(48)
    SECRET_KEY_FILE.write_text(SECRET_KEY)

WSL_DISTRO = os.environ.get("SPLATSPACE_WSL_DISTRO", "Ubuntu-22.04-SSD")
FASTGS_DIR = os.environ.get("SPLATSPACE_FASTGS_DIR", "/home/cruzer/FastGS")
FASTGS_PYTHON = os.environ.get(
    "SPLATSPACE_FASTGS_PYTHON", "/home/cruzer/miniconda3/envs/fastgs/bin/python"
)

ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]

MAX_UPLOAD_IMAGE_MB = 50
MAX_UPLOAD_VIDEO_MB = 2048
