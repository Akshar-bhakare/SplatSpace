import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from typing import List, Optional

import psutil
from fastapi import (
    Depends,
    FastAPI,
    File,
    HTTPException,
    Response,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import Image
from sqlalchemy.orm import Session

from .auth import (
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)
from .config import (
    ALLOWED_ORIGINS,
    FASTGS_DIR,
    FASTGS_PYTHON,
    MAX_UPLOAD_IMAGE_MB,
    MAX_UPLOAD_VIDEO_MB,
    PROJECTS_DIR,
    STORAGE_DIR,
    WSL_DISTRO,
)
from .database import Base, engine, ensure_migrations, get_db
from .job_queue import job_worker
from .models import (
    DatasetAnalysis,
    Job,
    MediaAsset,
    Notification,
    Project,
    Reconstruction,
    Scene,
    TrainingRun,
    User,
)
from .pipeline import make_thumbnail, probe_video_wsl, register_pipeline_handlers
from .schemas import (
    AuthLogin,
    AuthRegister,
    ExtractFramesRequest,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    Render360Request,
    TrainConfigRequest,
    TrainRequest,
    UserOut,
)
from .storage import delete_project_dir, ensure_project_dirs, sanitize_filename
from .ws_manager import ws_manager

Base.metadata.create_all(bind=engine)
ensure_migrations()

app = FastAPI(title="SplatSpace API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+):3000$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def on_startup():
    ws_manager.set_loop(asyncio.get_running_loop())
    register_pipeline_handlers()
    job_worker.start()


@app.on_event("shutdown")
def on_shutdown():
    job_worker.stop()


# ---------------- AUTH ----------------
@app.get("/api/auth/status")
def auth_status(db: Session = Depends(get_db)):
    has_user = db.query(User).first() is not None
    return {"initialized": has_user}


@app.post("/api/auth/register", response_model=UserOut)
def register(data: AuthRegister, response: Response, db: Session = Depends(get_db)):
    if db.query(User).filter(User.username == data.username).first():
        raise HTTPException(status_code=400, detail="Username already exists")
    user = User(username=data.username, password_hash=hash_password(data.password))
    db.add(user)
    db.commit()
    db.refresh(user)
    token = create_access_token(user.id, user.username)
    response.set_cookie("splatspace_token", token, httponly=True, samesite="lax", max_age=72 * 3600)
    return user


@app.post("/api/auth/login", response_model=UserOut)
def login(data: AuthLogin, response: Response, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == data.username).first()
    if not user or not verify_password(data.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid username or password")
    token = create_access_token(user.id, user.username)
    response.set_cookie("splatspace_token", token, httponly=True, samesite="lax", max_age=72 * 3600)
    return user


@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie("splatspace_token")
    return {"ok": True}


@app.get("/api/auth/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)):
    return user


# ---------------- PROJECTS ----------------
def _project_to_out(p: Project, db: Session) -> ProjectOut:
    assets = db.query(MediaAsset).filter(
        MediaAsset.project_id == p.id,
        MediaAsset.media_type.in_(["image", "extracted_frame"]),
        MediaAsset.status != "removed",
    ).all()
    img_count = len(assets)
    ds_bytes = sum(a.file_size or 0 for a in assets)
    thumb = next((f"/api/projects/{p.id}/media/{a.id}/thumbnail" for a in assets if a.thumbnail_path), None)
    has_splat = db.query(Scene).filter(Scene.project_id == p.id, Scene.original_ply_path != "").first() is not None
    recon = db.query(Reconstruction).filter(Reconstruction.project_id == p.id).order_by(Reconstruction.created_at.desc()).first()
    train = db.query(TrainingRun).filter(TrainingRun.project_id == p.id, TrainingRun.status == "completed").order_by(TrainingRun.created_at.desc()).first()
    return ProjectOut(
        id=p.id,
        name=p.name,
        description=p.description,
        source_type=p.source_type,
        status=p.status,
        created_at=p.created_at,
        updated_at=p.updated_at,
        image_count=img_count,
        dataset_size_bytes=ds_bytes,
        has_splat=has_splat,
        registered_images=recon.registered_images if recon else 0,
        total_images=recon.total_images if recon else 0,
        sparse_points=recon.sparse_points if recon else 0,
        recon_status=recon.status if recon else "pending",
        iterations=train.iterations if train else 0,
        thumbnail_url=thumb,
    )


@app.get("/api/projects", response_model=List[ProjectOut])
def list_projects(
    search: Optional[str] = None,
    sort: str = "updated_at",
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(Project)
    if search:
        q = q.filter(Project.name.ilike(f"%{search}%"))
    if sort == "created_at":
        q = q.order_by(Project.created_at.desc())
    else:
        q = q.order_by(Project.updated_at.desc())
    return [_project_to_out(p, db) for p in q.all()]


@app.post("/api/projects", response_model=ProjectOut)
def create_project(data: ProjectCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = Project(name=data.name, description=data.description, source_type=data.source_type, status="Draft")
    db.add(p)
    db.commit()
    db.refresh(p)
    ensure_project_dirs(p.id)
    return _project_to_out(p, db)


@app.get("/api/projects/{project_id}")
def get_project(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    analysis = db.query(DatasetAnalysis).filter(DatasetAnalysis.project_id == project_id).order_by(DatasetAnalysis.created_at.desc()).first()
    recon = db.query(Reconstruction).filter(Reconstruction.project_id == project_id).order_by(Reconstruction.created_at.desc()).first()
    train = db.query(TrainingRun).filter(TrainingRun.project_id == project_id).order_by(TrainingRun.created_at.desc()).first()
    scene = db.query(Scene).filter(Scene.project_id == project_id).order_by(Scene.created_at.desc()).first()
    token = create_access_token(user.id, user.username)
    return {
        "project": _project_to_out(p, db),
        "viewer_ply_path": f"/api/projects/{project_id}/view/{token}/scene.ply" if scene and scene.original_ply_path else "",
        "prep_status": p.prep_status,
        "colmap_status": p.colmap_status,
        "training_config": json.loads(p.training_config_json or "{}"),
        "analysis": json.loads(analysis.report_json) if analysis else None,
        "reconstruction": {
            "status": recon.status,
            "registered_images": recon.registered_images,
            "total_images": recon.total_images,
            "sparse_points": recon.sparse_points,
            "stages": json.loads(recon.stages_json or "{}"),
            "error_message": recon.error_message,
        } if recon else None,
        "training": {
            "status": train.status,
            "iterations": train.iterations,
            "completed_iterations": train.completed_iterations,
            "preset": train.preset,
            "resolution": train.resolution,
            "elapsed_seconds": train.elapsed_seconds,
            "ply_path": train.ply_path,
            "error_message": train.error_message,
        } if train else None,
        "scene": {
            "original_ply_path": scene.original_ply_path,
            "edited_scene_path": scene.edited_scene_path,
            "export_path": scene.export_path,
        } if scene else None,
    }


@app.patch("/api/projects/{project_id}", response_model=ProjectOut)
def update_project(project_id: str, data: ProjectUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    if data.name is not None:
        p.name = data.name
    if data.description is not None:
        p.description = data.description
    db.commit()
    db.refresh(p)
    return _project_to_out(p, db)


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    db.delete(p)
    db.commit()
    delete_project_dir(project_id)
    return {"ok": True}


# ---------------- MEDIA ----------------
ALLOWED_IMG_EXT = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_VID_EXT = {".mp4", ".mov", ".mkv", ".avi", ".webm"}


@app.post("/api/projects/{project_id}/media/images")
async def upload_images(
    project_id: str,
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    dirs = ensure_project_dirs(project_id)
    uploaded, failed = [], []

    for f in files:
        fname = sanitize_filename(f.filename or "image.jpg")
        ext = Path(fname).suffix.lower()
        if ext not in ALLOWED_IMG_EXT:
            failed.append({"filename": fname, "reason": f"Unsupported extension {ext}"})
            continue
        dest = dirs["source_images"] / fname
        size = 0
        too_large = False
        with open(dest, "wb") as out:
            while chunk := await f.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_IMAGE_MB * 1024 * 1024:
                    too_large = True
                    break
                out.write(chunk)
        if too_large:
            dest.unlink(missing_ok=True)
            failed.append({"filename": fname, "reason": "Exceeds 50 MB limit"})
            continue
        try:
            with Image.open(dest) as im:
                w, h = im.size
            thumb = dirs["thumbnails"] / f"{dest.stem}_thumb.jpg"
            make_thumbnail(dest, thumb)
            shutil.copy2(dest, dirs["dataset_images"] / fname)
            asset = MediaAsset(
                project_id=project_id,
                filename=fname,
                original_path=str(dest),
                thumbnail_path=str(thumb),
                media_type="image",
                file_size=size,
                metadata_json=json.dumps({"width": w, "height": h}),
                status="valid",
            )
            db.add(asset)
            db.commit()
            db.refresh(asset)
            uploaded.append({"id": asset.id, "filename": fname, "width": w, "height": h})
        except Exception as e:
            dest.unlink(missing_ok=True)
            failed.append({"filename": fname, "reason": f"Corrupted image: {e}"})
    p.status = "Preparing dataset"
    db.commit()
    return {"uploaded": uploaded, "failed": failed}


@app.post("/api/projects/{project_id}/media/video")
async def upload_video(
    project_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    fname = sanitize_filename(file.filename or "video.mp4")
    ext = Path(fname).suffix.lower()
    if ext not in ALLOWED_VID_EXT:
        raise HTTPException(status_code=400, detail=f"Unsupported video format: {ext}")
    dirs = ensure_project_dirs(project_id)
    dest = dirs["source_videos"] / fname
    size = 0
    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_UPLOAD_VIDEO_MB * 1024 * 1024:
                out.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail="Video exceeds 2 GB limit")
            out.write(chunk)
    meta = probe_video_wsl(dest)
    asset = MediaAsset(
        project_id=project_id,
        filename=fname,
        original_path=str(dest),
        media_type="video",
        file_size=size,
        metadata_json=json.dumps(meta),
        status="valid",
    )
    db.add(asset)
    p.source_type = "video"
    p.status = "Preparing dataset"
    db.commit()
    db.refresh(asset)
    return {"id": asset.id, "filename": fname, "metadata": meta}


@app.get("/api/projects/{project_id}/media")
def list_media(
    project_id: str,
    page: int = 1,
    page_size: int = 60,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(MediaAsset).filter(MediaAsset.project_id == project_id, MediaAsset.status != "removed")
    total = q.count()
    items = q.order_by(MediaAsset.created_at.asc()).offset((page - 1) * page_size).limit(page_size).all()
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [
            {
                "id": a.id,
                "filename": a.filename,
                "media_type": a.media_type,
                "file_size": a.file_size,
                "status": a.status,
                "metadata": json.loads(a.metadata_json or "{}"),
                "thumbnail_url": f"/api/projects/{project_id}/media/{a.id}/thumbnail" if a.thumbnail_path else None,
            }
            for a in items
        ],
    }


@app.get("/api/projects/{project_id}/media/{media_id}/thumbnail")
def get_thumbnail(project_id: str, media_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    a = db.query(MediaAsset).filter(MediaAsset.id == media_id, MediaAsset.project_id == project_id).first()
    if not a or not a.thumbnail_path or not Path(a.thumbnail_path).exists():
        raise HTTPException(status_code=404, detail="Thumbnail not found")
    return FileResponse(a.thumbnail_path)


@app.delete("/api/projects/{project_id}/media/{media_id}")
def delete_media(project_id: str, media_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    a = db.query(MediaAsset).filter(MediaAsset.id == media_id, MediaAsset.project_id == project_id).first()
    if not a:
        raise HTTPException(status_code=404, detail="Media not found")
    a.status = "removed"
    dirs = ensure_project_dirs(project_id)
    (dirs["dataset_images"] / a.filename).unlink(missing_ok=True)
    db.commit()
    return {"ok": True}


# ---------------- PROCESSING ----------------
@app.post("/api/projects/{project_id}/extract-frames")
def enqueue_extract(project_id: str, req: ExtractFramesRequest, user: User = Depends(get_current_user)):
    job = job_worker.enqueue(project_id, "extract_frames", req.model_dump())
    return {"job_id": job.id, "status": job.status}


@app.post("/api/projects/{project_id}/analyze-dataset")
def enqueue_analyze(project_id: str, user: User = Depends(get_current_user)):
    job = job_worker.enqueue(project_id, "analyze_dataset", {})
    return {"job_id": job.id, "status": job.status}


@app.post("/api/projects/{project_id}/match-images")
def enqueue_match(project_id: str, user: User = Depends(get_current_user)):
    job = job_worker.enqueue(project_id, "colmap_match", {})
    return {"job_id": job.id, "status": job.status}


@app.post("/api/projects/{project_id}/prepare")
def enqueue_prepare(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    img_count = db.query(MediaAsset).filter(
        MediaAsset.project_id == project_id,
        MediaAsset.media_type.in_(["image", "extracted_frame"]),
        MediaAsset.status != "removed",
    ).count()
    if img_count < 3:
        raise HTTPException(status_code=400, detail="At least 3 images are required to prepare the dataset.")
    p.prep_status = "Processing"
    p.status = "Preparing dataset"
    db.commit()
    job = job_worker.enqueue(project_id, "prepare_dataset", {})
    return {"job_id": job.id, "status": job.status}


@app.get("/api/projects/{project_id}/preparation-status")
def get_preparation_status(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    analysis = db.query(DatasetAnalysis).filter(DatasetAnalysis.project_id == project_id).order_by(DatasetAnalysis.created_at.desc()).first()
    recon = db.query(Reconstruction).filter(Reconstruction.project_id == project_id).order_by(Reconstruction.created_at.desc()).first()
    return {
        "prep_status": p.prep_status,
        "colmap_status": p.colmap_status,
        "ready_for_training": recon is not None and recon.status == "success",
        "analysis": json.loads(analysis.report_json) if analysis else None,
        "reconstruction": {
            "status": recon.status,
            "registered_images": recon.registered_images,
            "total_images": recon.total_images,
            "sparse_points": recon.sparse_points,
            "stages": json.loads(recon.stages_json or "{}"),
            "error_message": recon.error_message,
        } if recon else None,
    }


@app.get("/api/projects/{project_id}/training-config")
def get_training_config(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    cfg = json.loads(p.training_config_json or "{}")
    defaults = {
        "iterations": cfg.get("iterations", 5000),
        "preset": cfg.get("preset", "balanced"),
        "resolution": cfg.get("resolution", 2),
        "checkpoint_interval": cfg.get("checkpoint_interval", 2500),
        "data_device": cfg.get("data_device", "cpu"),
        "output_name": cfg.get("output_name", "scene_splat"),
    }
    # Estimate training time only from previous completed runs
    completed_runs = db.query(TrainingRun).filter(
        TrainingRun.status == "completed",
        TrainingRun.elapsed_seconds > 0,
        TrainingRun.iterations > 0,
    ).all()
    sec_per_iter = None
    if completed_runs:
        rates = [r.elapsed_seconds / r.iterations for r in completed_runs]
        sec_per_iter = round(sum(rates) / len(rates), 4)
    return {
        "config": defaults,
        "sec_per_iter_estimate": sec_per_iter,
    }


@app.post("/api/projects/{project_id}/training-config")
def save_training_config(project_id: str, req: TrainConfigRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    p.training_config_json = json.dumps(req.model_dump())
    db.commit()
    return {"ok": True, "config": req.model_dump()}


@app.post("/api/projects/{project_id}/train")
def enqueue_train(project_id: str, req: TrainRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    p = db.query(Project).filter(Project.id == project_id).first()
    if not p:
        raise HTTPException(status_code=404, detail="Project not found")
    recon = db.query(Reconstruction).filter(
        Reconstruction.project_id == project_id,
        Reconstruction.status == "success",
    ).first()
    if not recon:
        raise HTTPException(status_code=400, detail="Valid COLMAP sparse reconstruction is required before training.")
    p.training_config_json = json.dumps(req.model_dump())
    db.commit()
    job = job_worker.enqueue(project_id, "fastgs_train", req.model_dump())
    return {"job_id": job.id, "status": job.status}


@app.get("/api/projects/{project_id}/training-status")
def get_training_status(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = db.query(TrainingRun).filter(TrainingRun.project_id == project_id).order_by(TrainingRun.created_at.desc()).first()
    job = db.query(Job).filter(Job.project_id == project_id, Job.type == "fastgs_train").order_by(Job.created_at.desc()).first()
    return {
        "run": {
            "status": run.status,
            "iterations": run.iterations,
            "completed_iterations": run.completed_iterations,
            "preset": run.preset,
            "resolution": run.resolution,
            "elapsed_seconds": run.elapsed_seconds,
            "start_time": run.start_time,
            "end_time": run.end_time,
            "ply_path": run.ply_path,
            "error_message": run.error_message,
        } if run else None,
        "job": job,
    }


@app.get("/api/projects/{project_id}/training-results")
def get_training_results(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = db.query(TrainingRun).filter(TrainingRun.project_id == project_id, TrainingRun.status == "completed").order_by(TrainingRun.created_at.desc()).first()
    scene = db.query(Scene).filter(Scene.project_id == project_id).order_by(Scene.created_at.desc()).first()
    ply_size = 0
    ply_valid = False
    if scene and scene.original_ply_path and Path(scene.original_ply_path).exists():
        ply_size = Path(scene.original_ply_path).stat().st_size
        ply_valid = ply_size > 0
    return {
        "ply_valid": ply_valid,
        "ply_size_bytes": ply_size,
        "ply_path": scene.original_ply_path if scene else "",
        "iterations": run.iterations if run else 0,
        "elapsed_seconds": run.elapsed_seconds if run else 0.0,
        "preset": run.preset if run else "balanced",
    }


# ---------------- NOTIFICATIONS ----------------
@app.get("/api/notifications")
def list_notifications(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return db.query(Notification).order_by(Notification.created_at.desc()).limit(30).all()


@app.post("/api/notifications/{notif_id}/read")
def mark_notification_read(notif_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    n = db.query(Notification).filter(Notification.id == notif_id).first()
    if n:
        n.is_read = True
        db.commit()
    return {"ok": True}


@app.post("/api/notifications/read-all")
def mark_all_notifications_read(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    db.query(Notification).filter(Notification.is_read == False).update({"is_read": True})
    db.commit()
    return {"ok": True}


@app.post("/api/projects/{project_id}/render-360")
def enqueue_render_360(project_id: str, req: Render360Request, user: User = Depends(get_current_user)):
    job = job_worker.enqueue(project_id, "render_360", req.model_dump())
    return {"job_id": job.id, "status": job.status}


# ---------------- JOBS ----------------
@app.get("/api/jobs")
def list_jobs(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    jobs = db.query(Job).order_by(Job.created_at.desc()).limit(100).all()
    return jobs


@app.get("/api/projects/{project_id}/jobs")
def list_project_jobs(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return db.query(Job).filter(Job.project_id == project_id).order_by(Job.created_at.desc()).all()


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    j = db.query(Job).filter(Job.id == job_id).first()
    if not j:
        raise HTTPException(status_code=404, detail="Job not found")
    return j


@app.get("/api/jobs/{job_id}/logs")
def get_job_logs(job_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    j = db.query(Job).filter(Job.id == job_id).first()
    if not j:
        raise HTTPException(status_code=404, detail="Job not found")
    if not j.logs_path or not Path(j.logs_path).exists():
        return {"logs": ""}
    text = Path(j.logs_path).read_text(encoding="utf-8", errors="replace")
    return {"logs": text[-20000:]}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str, user: User = Depends(get_current_user)):
    ok = job_worker.cancel_job(job_id)
    return {"cancelled": ok}


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    old = db.query(Job).filter(Job.id == job_id).first()
    if not old:
        raise HTTPException(status_code=404, detail="Job not found")
    params = json.loads(old.params_json or "{}")
    new_job = job_worker.enqueue(old.project_id, old.type, params)
    return {"job_id": new_job.id, "status": new_job.status}


@app.post("/api/jobs/clear-failed")
def clear_failed_jobs(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    deleted = db.query(Job).filter(Job.status.in_(["Failed", "Cancelled"])).delete(synchronize_session=False)
    db.commit()
    return {"cleared": deleted}


@app.post("/api/jobs/scheduler/pause")
def pause_scheduler(user: User = Depends(get_current_user)):
    job_worker.set_paused(True)
    return {"paused": True}


@app.post("/api/jobs/scheduler/resume")
def resume_scheduler(user: User = Depends(get_current_user)):
    job_worker.set_paused(False)
    return {"paused": False}


# ---------------- EDITOR & EXPORTS ----------------
@app.get("/api/projects/{project_id}/ply")
@app.get("/api/projects/{project_id}/scene.ply")
def download_project_ply(project_id: str, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    scene = db.query(Scene).filter(Scene.project_id == project_id).order_by(Scene.created_at.desc()).first()
    if not scene or not scene.original_ply_path or not Path(scene.original_ply_path).exists():
        raise HTTPException(status_code=404, detail="Trained PLY not found")
    return FileResponse(scene.original_ply_path, media_type="application/octet-stream", filename=f"project_{project_id}.ply")


@app.get("/api/projects/{project_id}/view/{token}/scene.ply")
def view_project_ply(project_id: str, token: str, db: Session = Depends(get_db)):
    from .auth import decode_token
    payload = decode_token(token)
    if not payload or "sub" not in payload:
        raise HTTPException(status_code=401, detail="Invalid viewer token")
    scene = db.query(Scene).filter(Scene.project_id == project_id).order_by(Scene.created_at.desc()).first()
    if not scene or not scene.original_ply_path or not Path(scene.original_ply_path).exists():
        raise HTTPException(status_code=404, detail="Trained PLY not found")
    return FileResponse(scene.original_ply_path, media_type="application/octet-stream", filename="scene.ply")


@app.post("/api/projects/{project_id}/exports")
async def save_edited_export(
    project_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    dirs = ensure_project_dirs(project_id)
    fname = sanitize_filename(file.filename or "edited.ply")
    dest = dirs["output_exports"] / fname
    with open(dest, "wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)
    scene = db.query(Scene).filter(Scene.project_id == project_id).order_by(Scene.created_at.desc()).first()
    if scene:
        scene.export_path = str(dest)
        db.commit()
    return {"ok": True, "export_path": str(dest)}


# ---------------- SYSTEM ----------------
@app.get("/api/system/health")
def health():
    return {"status": "ok"}


@app.get("/api/system/status")
def system_status(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    queued = db.query(Job).filter(Job.status == "Queued").count()
    engine_state = "Processing" if job_worker.is_busy() else ("Queued" if queued > 0 else "Idle")
    return {
        "engine_state": engine_state,
        "active_job_id": job_worker.active_job_id(),
        "queued_count": queued,
    }


@app.get("/api/system/hardware")
def system_hardware(user: User = Depends(get_current_user)):
    vm = psutil.virtual_memory()
    disk = psutil.disk_usage(str(STORAGE_DIR))
    gpu_info = {"name": "Unavailable", "vram_total_mb": 0, "vram_used_mb": 0, "utilization_gpu": 0, "temperature_gpu": 0}
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip():
            parts = [x.strip() for x in res.stdout.strip().split(",")]
            gpu_info = {
                "name": parts[0],
                "vram_total_mb": int(parts[1]),
                "vram_used_mb": int(parts[2]),
                "utilization_gpu": int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else 0,
                "temperature_gpu": int(parts[4]) if len(parts) > 4 and parts[4].isdigit() else 0,
            }
    except Exception:
        pass
    return {
        "gpu": gpu_info,
        "cpu_percent": round(psutil.cpu_percent(interval=None), 1),
        "ram_total_gb": round(vm.total / (1024**3), 2),
        "ram_used_gb": round((vm.total - vm.available) / (1024**3), 2),
        "ram_available_gb": round(vm.available / (1024**3), 2),
        "disk_free_gb": round(disk.free / (1024**3), 2),
        "paths": {
            "wsl_distro": WSL_DISTRO,
            "fastgs_dir": FASTGS_DIR,
            "fastgs_python": FASTGS_PYTHON,
            "storage_dir": str(STORAGE_DIR),
        },
    }


@app.get("/api/system/telemetry")
def system_telemetry(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    vm = psutil.virtual_memory()
    queued = db.query(Job).filter(Job.status == "Queued").count()
    active_job = db.query(Job).filter(Job.status == "Running").first()
    gpu = {"name": "NVIDIA GTX 1650", "vram_total_mb": 4096, "vram_used_mb": 0, "utilization_gpu": 0, "temperature_gpu": 0}
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=3,
        )
        if res.returncode == 0 and res.stdout.strip():
            parts = [x.strip() for x in res.stdout.strip().split(",")]
            gpu = {
                "name": parts[0],
                "vram_total_mb": int(parts[1]),
                "vram_used_mb": int(parts[2]),
                "utilization_gpu": int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else 0,
                "temperature_gpu": int(parts[4]) if len(parts) > 4 and parts[4].isdigit() else 0,
            }
    except Exception:
        pass
    return {
        "gpu": gpu,
        "cpu_percent": round(psutil.cpu_percent(interval=None), 1),
        "ram_used_gb": round((vm.total - vm.available) / (1024**3), 1),
        "ram_total_gb": round(vm.total / (1024**3), 1),
        "active_count": 1 if job_worker.is_busy() else 0,
        "queued_count": queued,
        "scheduler_paused": job_worker.is_paused(),
        "active_job_id": active_job.id if active_job else None,
        "active_job_type": active_job.type if active_job else None,
    }


# ---------------- WEBSOCKET ----------------
@app.websocket("/ws/jobs")
async def websocket_jobs(websocket: WebSocket):
    await ws_manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
