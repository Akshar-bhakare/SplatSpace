# SplatSpace

Local-first 3D Gaussian Splatting workstation powered by **FastGS**, **COLMAP**, **FFmpeg**, **FastAPI**, **Next.js**, and **PlayCanvas SuperSplat**.

## Directory Structure
- `backend/` — FastAPI server, SQLite (`storage/splatspace.db`), sequential job queue, FFmpeg/OpenCV/COLMAP/FastGS pipeline
- `frontend/` — Next.js App Router UI + self-hosted SuperSplat Editor (`frontend/public/supersplat`)
- `supersplat/` — Official PlayCanvas SuperSplat repository (MIT License preserved)
- `storage/projects/` — Per-project media, COLMAP sparse models, FastGS outputs, and exports

## Startup Commands

### 1. Backend (FastAPI on `http://localhost:8000`)
```powershell
cd "c:\Users\AKSHAR\Desktop\Personal Project\SplatSpace\backend"
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000
```

### 2. Frontend (Next.js on `http://localhost:3000`)
```powershell
cd "c:\Users\AKSHAR\Desktop\Personal Project\SplatSpace\frontend"
npm run start
```
