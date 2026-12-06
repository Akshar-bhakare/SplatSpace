import hashlib
import json
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import List, Optional, Tuple
import cv2
import numpy as np
from PIL import Image

from .config import FASTGS_DIR, FASTGS_PYTHON, WSL_DISTRO
from .database import SessionLocal
from .job_queue import job_worker
from datetime import datetime, timezone
from .models import (
    DatasetAnalysis,
    Job,
    MediaAsset,
    Notification,
    Project,
    Reconstruction,
    Scene,
    TrainingRun,
)
from .storage import ensure_project_dirs, windows_to_wsl_path
from .ws_manager import ws_manager


def _update_job(job_id: str, stage: Optional[str] = None, progress: Optional[float] = None, log_line: Optional[str] = None, extra: Optional[dict] = None):
    db = SessionLocal()
    try:
        j = db.query(Job).filter(Job.id == job_id).first()
        if not j:
            return
        if stage is not None:
            j.current_stage = stage
        if progress is not None:
            j.progress = max(0.0, min(1.0, float(progress)))
        db.commit()
        if log_line and j.logs_path:
            with open(j.logs_path, "a", encoding="utf-8", errors="replace") as f:
                f.write(log_line.rstrip() + "\n")
        payload = {
            "event": "job_update",
            "job_id": j.id,
            "project_id": j.project_id,
            "type": j.type,
            "status": j.status,
            "progress": j.progress,
            "current_stage": j.current_stage,
            "error": j.error,
        }
        if log_line:
            payload["log"] = log_line.rstrip()
        if extra:
            payload.update(extra)
        ws_manager.broadcast_sync(payload)
    finally:
        db.close()


def _set_project_status(project_id: str, status: str, prep_status: Optional[str] = None, colmap_status: Optional[str] = None):
    db = SessionLocal()
    try:
        p = db.query(Project).filter(Project.id == project_id).first()
        if p:
            p.status = status
            if prep_status is not None:
                p.prep_status = prep_status
            if colmap_status is not None:
                p.colmap_status = colmap_status
            db.commit()
    finally:
        db.close()


def _create_notification(project_id: str, ntype: str, title: str, message: str, action_label: str, action_url: str):
    db = SessionLocal()
    try:
        existing = db.query(Notification).filter(
            Notification.project_id == project_id,
            Notification.type == ntype,
            Notification.is_read == False,
        ).first()
        if existing:
            return
        n = Notification(
            project_id=project_id,
            type=ntype,
            title=title,
            message=message,
            action_label=action_label,
            action_url=action_url,
            is_read=False,
        )
        db.add(n)
        db.commit()
        db.refresh(n)
        ws_manager.broadcast_sync({
            "event": "notification",
            "id": n.id,
            "project_id": project_id,
            "type": ntype,
            "title": title,
            "message": message,
            "action_label": action_label,
            "action_url": action_url,
        })
    finally:
        db.close()


def _run_wsl_streaming(job_id: str, cmd: List[str], on_line=None) -> int:
    full_cmd = ["wsl", "-d", WSL_DISTRO, "--"] + cmd
    proc = subprocess.Popen(
        full_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=0,
    )
    job_worker.set_active_process(proc)
    try:
        assert proc.stdout is not None
        buf = []
        while True:
            ch = proc.stdout.read(1)
            if not ch:
                break
            if job_worker.is_cancelled(job_id):
                proc.terminate()
                raise RuntimeError("Cancelled by user")
            if ch in ("\r", "\n"):
                line = "".join(buf).strip()
                buf.clear()
                if line:
                    if on_line:
                        on_line(line)
                    else:
                        _update_job(job_id, log_line=line)
            else:
                buf.append(ch)
        if buf:
            line = "".join(buf).strip()
            if line:
                if on_line:
                    on_line(line)
                else:
                    _update_job(job_id, log_line=line)
        proc.wait()
        return proc.returncode
    finally:
        job_worker.set_active_process(None)


def probe_video_wsl(video_path: Path) -> dict:
    wsl_vid = windows_to_wsl_path(video_path)
    cmd = [
        "wsl", "-d", WSL_DISTRO, "--",
        "ffprobe", "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams", wsl_vid,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if res.returncode != 0:
        return {"error": res.stderr.strip() or "ffprobe failed"}
    data = json.loads(res.stdout or "{}")
    vstream = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
    fmt = data.get("format", {})
    duration = float(fmt.get("duration") or vstream.get("duration") or 0.0)
    fps_raw = vstream.get("r_frame_rate", "0/1")
    try:
        num, den = fps_raw.split("/")
        fps = round(float(num) / float(den), 2) if float(den) > 0 else 0.0
    except Exception:
        fps = 0.0
    return {
        "duration": round(duration, 2),
        "width": int(vstream.get("width") or 0),
        "height": int(vstream.get("height") or 0),
        "fps": fps,
        "codec": vstream.get("codec_name", "unknown"),
        "size_bytes": int(fmt.get("size") or 0),
    }


def make_thumbnail(src_path: Path, thumb_path: Path, max_dim: int = 320):
    try:
        with Image.open(src_path) as im:
            im.thumbnail((max_dim, max_dim))
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            im.save(thumb_path, "JPEG", quality=80)
    except Exception:
        pass


def handle_extract_frames(job_id: str, project_id: str, params: dict):
    _set_project_status(project_id, "Preparing dataset")
    dirs = ensure_project_dirs(project_id)
    video_id = params.get("video_id")
    frame_count = int(params.get("frame_count", 60))

    db = SessionLocal()
    try:
        asset = db.query(MediaAsset).filter(MediaAsset.id == video_id, MediaAsset.project_id == project_id).first()
        if not asset:
            raise RuntimeError("Video asset not found")
        video_path = Path(asset.original_path)
    finally:
        db.close()

    _update_job(job_id, stage="Inspecting video metadata", progress=0.05, log_line=f"Probing {video_path.name}")
    meta = probe_video_wsl(video_path)
    duration = meta.get("duration", 0.0)
    if duration <= 0:
        raise RuntimeError("Could not determine video duration via ffprobe.")

    fps_extract = max(0.1, frame_count / duration)
    out_dir = dirs["dataset_images"]
    for old in out_dir.glob("frame_*.jpg"):
        old.unlink(missing_ok=True)

    wsl_vid = windows_to_wsl_path(video_path)
    wsl_out = windows_to_wsl_path(out_dir) + "/frame_%05d.jpg"

    _update_job(job_id, stage=f"Extracting ~{frame_count} frames", progress=0.15, log_line=f"FFmpeg fps={fps_extract:.4f} over {duration:.2f}s")
    rc = _run_wsl_streaming(
        job_id,
        ["ffmpeg", "-y", "-i", wsl_vid, "-vf", f"fps={fps_extract:.6f}", "-qscale:v", "2", wsl_out],
    )
    if rc != 0:
        raise RuntimeError(f"FFmpeg extraction failed with exit code {rc}")

    extracted = sorted(out_dir.glob("frame_*.jpg"))
    _update_job(job_id, stage="Registering extracted frames", progress=0.85, log_line=f"Extracted {len(extracted)} frames")

    db = SessionLocal()
    try:
        db.query(MediaAsset).filter(MediaAsset.project_id == project_id, MediaAsset.media_type == "extracted_frame").delete()
        for fpath in extracted:
            thumb = dirs["thumbnails"] / f"{fpath.stem}_thumb.jpg"
            make_thumbnail(fpath, thumb)
            with Image.open(fpath) as im:
                w, h = im.size
            db.add(MediaAsset(
                project_id=project_id,
                filename=fpath.name,
                original_path=str(fpath),
                thumbnail_path=str(thumb),
                media_type="extracted_frame",
                file_size=fpath.stat().st_size,
                metadata_json=json.dumps({"width": w, "height": h}),
                status="valid",
            ))
        db.commit()
    finally:
        db.close()

    _set_project_status(project_id, "Checking image quality")
    _update_job(job_id, stage="Extraction complete", progress=1.0, log_line=f"Registered {len(extracted)} frames.")


def handle_analyze_dataset(job_id: str, project_id: str, params: dict):
    _set_project_status(project_id, "Checking image quality")
    dirs = ensure_project_dirs(project_id)

    db = SessionLocal()
    try:
        assets = db.query(MediaAsset).filter(
            MediaAsset.project_id == project_id,
            MediaAsset.media_type.in_(["image", "extracted_frame"]),
            MediaAsset.status != "removed",
        ).all()
        asset_list = [(a.id, a.filename, Path(a.original_path)) for a in assets]
    finally:
        db.close()

    if not asset_list:
        raise RuntimeError("No images found in project to analyze.")

    # Ensure dataset/images has copies/links of valid images
    ds_dir = dirs["dataset_images"]
    seen_hashes = {}
    blurry = []
    dark = []
    overexposed = []
    duplicates = []
    corrupted = []
    usable = 0
    total = len(asset_list)

    for idx, (aid, fname, fpath) in enumerate(asset_list):
        if job_worker.is_cancelled(job_id):
            raise RuntimeError("Cancelled by user")
        _update_job(job_id, stage=f"Analyzing {idx+1}/{total}: {fname}", progress=(idx / max(1, total)) * 0.9)

        img = cv2.imread(str(fpath))
        if img is None:
            corrupted.append({"id": aid, "filename": fname, "reason": "unreadable"})
            continue

        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        mean_luma = float(np.mean(gray))
        small = cv2.resize(gray, (16, 16))
        dhash = hashlib.md5(small.tobytes()).hexdigest()

        flag_reason = None
        if dhash in seen_hashes:
            flag_reason = "duplicate"
            duplicates.append({"id": aid, "filename": fname, "duplicate_of": seen_hashes[dhash]})
        else:
            seen_hashes[dhash] = fname
            if lap_var < 35.0:
                flag_reason = "blurry"
                blurry.append({"id": aid, "filename": fname, "sharpness": round(lap_var, 2)})
            elif mean_luma < 25.0:
                flag_reason = "low_exposure"
                dark.append({"id": aid, "filename": fname, "brightness": round(mean_luma, 1)})
            elif mean_luma > 235.0:
                flag_reason = "overexposed"
                overexposed.append({"id": aid, "filename": fname, "brightness": round(mean_luma, 1)})

        if flag_reason is None:
            usable += 1
            dest = ds_dir / fname
            if fpath.resolve() != dest.resolve() and not dest.exists():
                shutil.copy2(fpath, dest)

        db = SessionLocal()
        try:
            a = db.query(MediaAsset).filter(MediaAsset.id == aid).first()
            if a:
                a.status = "flagged" if flag_reason else "valid"
                meta = json.loads(a.metadata_json or "{}")
                meta.update({"sharpness": round(lap_var, 2), "brightness": round(mean_luma, 1), "flag": flag_reason})
                a.metadata_json = json.dumps(meta)
                db.commit()
        finally:
            db.close()

    warnings = []
    if usable < 15:
        warnings.append("Too few usable images (<15). Capture more overlapping viewpoints.")
    if len(duplicates) > total * 0.25:
        warnings.append("Many visually similar/duplicate frames detected.")
    if len(blurry) > total * 0.2:
        warnings.append("High proportion of blurry frames; camera movement may be too fast.")

    flagged_count = len(blurry) + len(dark) + len(overexposed) + len(duplicates) + len(corrupted)
    rejected_count = len(corrupted)
    warning_count = flagged_count - rejected_count
    overall_quality = "Passed"
    if usable < 10 or rejected_count > total * 0.5:
        overall_quality = "Failed"
    elif warning_count > 0 or warnings:
        overall_quality = "Warning"

    report = {
        "total_images": total,
        "usable_images": usable,
        "accepted_images": usable,
        "warning_images": warning_count,
        "rejected_images": rejected_count,
        "flagged_images": flagged_count,
        "overall_quality": overall_quality,
        "blurry": blurry,
        "low_exposure": dark,
        "overexposed": overexposed,
        "duplicates": duplicates,
        "corrupted": corrupted,
        "warnings": warnings,
    }

    db = SessionLocal()
    try:
        db.add(DatasetAnalysis(
            project_id=project_id,
            total_images=total,
            usable_images=usable,
            flagged_images=flagged_count,
            report_json=json.dumps(report),
        ))
        db.commit()
    finally:
        db.close()

    _update_job(job_id, stage="Quality analysis complete", progress=1.0, log_line=f"Usable: {usable}/{total}, Flagged: {flagged_count}")


def _save_colmap_stages(project_id: str, stages: dict, status: str = "running", reg: int = 0, total: int = 0, pts: int = 0, out_path: str = "", err: str = ""):
    db = SessionLocal()
    try:
        rec = db.query(Reconstruction).filter(Reconstruction.project_id == project_id).order_by(Reconstruction.created_at.desc()).first()
        if not rec or rec.status not in ("running", "pending"):
            rec = Reconstruction(project_id=project_id, status=status)
            db.add(rec)
        rec.status = status
        rec.registered_images = reg
        rec.total_images = total
        rec.sparse_points = pts
        rec.output_path = out_path
        rec.error_message = err
        rec.stages_json = json.dumps(stages)
        db.commit()
    finally:
        db.close()


def handle_colmap_match(job_id: str, project_id: str, params: dict):
    _set_project_status(project_id, "Feature extraction", prep_status="Processing", colmap_status="Processing")
    dirs = ensure_project_dirs(project_id)
    ds_dir = dirs["dataset_images"]
    images = list(ds_dir.glob("*"))
    total_images = len(images)
    if total_images < 3:
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError("At least 3 usable images are required for COLMAP reconstruction.")

    colmap_dir = dirs["colmap"]
    db_file = colmap_dir / "database.db"
    sparse_dir = dirs["colmap_sparse"]
    if db_file.exists():
        db_file.unlink()
    if sparse_dir.exists():
        shutil.rmtree(sparse_dir)
    sparse_dir.mkdir(parents=True, exist_ok=True)

    wsl_work = f"/tmp/splatspace_colmap_{project_id}"
    wsl_db = f"{wsl_work}/database.db"
    wsl_img = windows_to_wsl_path(ds_dir)
    wsl_sparse = f"{wsl_work}/sparse"
    wsl_final_colmap = windows_to_wsl_path(colmap_dir)
    subprocess.run(["wsl", "-d", WSL_DISTRO, "--", "bash", "-c", f"rm -rf {wsl_work} && mkdir -p {wsl_sparse}"], check=True)

    def now_iso():
        return datetime.now(timezone.utc).isoformat()

    stages = {
        "feature_extraction": {"label": "Feature Extraction", "status": "Processing", "started_at": now_iso(), "completed_at": None, "description": f"Extracting local features from {total_images} images"},
        "feature_matching": {"label": "Feature Matching", "status": "Not Started", "started_at": None, "completed_at": None, "description": "Matching image keypoints across viewpoints"},
        "sparse_reconstruction": {"label": "Sparse Reconstruction", "status": "Not Started", "started_at": None, "completed_at": None, "description": "Estimating camera poses and 3D tie points"},
        "reconstruction_validation": {"label": "Reconstruction Validation", "status": "Not Started", "started_at": None, "completed_at": None, "description": "Verifying sparse model and registered cameras"},
    }
    _save_colmap_stages(project_id, stages, "running", 0, total_images)

    feat_re = re.compile(r"Processed file \[(\d+)/(\d+)\]")
    def on_feat_line(line: str):
        m = feat_re.search(line)
        if m:
            cur, tot = int(m.group(1)), max(1, int(m.group(2)))
            _update_job(job_id, stage=f"Feature Extraction ({cur}/{tot})", progress=0.05 + 0.30 * (cur / tot), log_line=line)
        else:
            _update_job(job_id, log_line=line)

    _update_job(job_id, stage="Feature Extraction", progress=0.05, log_line=f"Running feature_extractor on {total_images} images (max_image_size=1600, num_threads=2)")
    rc = _run_wsl_streaming(job_id, [
        "env", "QT_QPA_PLATFORM=offscreen",
        "colmap", "feature_extractor",
        "--database_path", wsl_db,
        "--image_path", wsl_img,
        "--ImageReader.single_camera", "1",
        "--SiftExtraction.use_gpu", "0",
        "--SiftExtraction.num_threads", "2",
        "--SiftExtraction.max_image_size", "1600",
    ], on_line=on_feat_line)
    if rc != 0:
        stages["feature_extraction"]["status"] = "Failed"
        _save_colmap_stages(project_id, stages, "failed", 0, total_images, 0, "", f"Feature extraction failed (exit {rc})")
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError(f"COLMAP feature_extractor failed (exit {rc})")
    stages["feature_extraction"]["status"] = "Completed"
    stages["feature_extraction"]["completed_at"] = now_iso()

    stages["feature_matching"]["status"] = "Processing"
    stages["feature_matching"]["started_at"] = now_iso()
    _save_colmap_stages(project_id, stages, "running", 0, total_images)
    _set_project_status(project_id, "Matching", colmap_status="Processing")
    match_re = re.compile(r"Matching block \[(\d+)/(\d+),\s*(\d+)/(\d+)\]")
    def on_match_line(line: str):
        m = match_re.search(line)
        if m:
            r, n, c, _ = int(m.group(1)), max(1, int(m.group(2))), int(m.group(3)), int(m.group(4))
            total_blocks = n * (n + 1) // 2
            # Number of upper-triangular blocks completed up to (r, c)
            done_blocks = sum(n - i + 1 for i in range(1, r)) + (c - r + 1)
            frac = min(1.0, max(0.0, done_blocks / max(1, total_blocks)))
            _update_job(
                job_id,
                stage=f"Feature Matching ({done_blocks}/{total_blocks} blocks)",
                progress=0.35 + 0.35 * frac,
                log_line=line,
            )
        else:
            _update_job(job_id, log_line=line)

    _update_job(job_id, stage="Feature Matching", progress=0.35, log_line="Running exhaustive_matcher (num_threads=2, block_size=15)")
    rc = _run_wsl_streaming(job_id, [
        "env", "QT_QPA_PLATFORM=offscreen",
        "colmap", "exhaustive_matcher",
        "--database_path", wsl_db,
        "--SiftMatching.use_gpu", "0",
        "--SiftMatching.num_threads", "2",
        "--ExhaustiveMatching.block_size", "15",
    ], on_line=on_match_line)
    if rc != 0:
        stages["feature_matching"]["status"] = "Failed"
        _save_colmap_stages(project_id, stages, "failed", 0, total_images, 0, "", f"Feature matching failed (exit {rc})")
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError(f"COLMAP exhaustive_matcher failed (exit {rc})")
    stages["feature_matching"]["status"] = "Completed"
    stages["feature_matching"]["completed_at"] = now_iso()

    stages["sparse_reconstruction"]["status"] = "Processing"
    stages["sparse_reconstruction"]["started_at"] = now_iso()
    _save_colmap_stages(project_id, stages, "running", 0, total_images)
    _set_project_status(project_id, "Reconstruction", colmap_status="Processing")
    map_re = re.compile(r"Registering image #\d+ \((\d+)\)")
    def on_map_line(line: str):
        m = map_re.search(line)
        if m:
            reg_so_far = int(m.group(1))
            _update_job(job_id, stage=f"Sparse Reconstruction ({reg_so_far}/{total_images} registered)", progress=0.70 + 0.25 * min(1.0, reg_so_far / max(1, total_images)), log_line=line)
        else:
            _update_job(job_id, log_line=line)

    _update_job(job_id, stage="Sparse Reconstruction", progress=0.70, log_line="Running colmap mapper (num_threads=2)")
    rc = _run_wsl_streaming(job_id, [
        "env", "QT_QPA_PLATFORM=offscreen",
        "colmap", "mapper",
        "--database_path", wsl_db,
        "--image_path", wsl_img,
        "--output_path", wsl_sparse,
        "--Mapper.num_threads", "2",
    ], on_line=on_map_line)
    if rc != 0:
        stages["sparse_reconstruction"]["status"] = "Failed"
        _save_colmap_stages(project_id, stages, "failed", 0, total_images, 0, "", f"Sparse mapper failed (exit {rc})")
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError(f"COLMAP mapper failed (exit {rc})")
    stages["sparse_reconstruction"]["status"] = "Completed"
    stages["sparse_reconstruction"]["completed_at"] = now_iso()

    stages["reconstruction_validation"]["status"] = "Processing"
    stages["reconstruction_validation"]["started_at"] = now_iso()
    _save_colmap_stages(project_id, stages, "running", 0, total_images)
    _update_job(job_id, stage="Reconstruction Validation", progress=0.9, log_line="Validating sparse model")

    model_0_wsl = f"{wsl_sparse}/0"
    check_m0 = subprocess.run(
        ["wsl", "-d", WSL_DISTRO, "--", "test", "-f", f"{model_0_wsl}/images.bin"],
        capture_output=True,
    )
    if check_m0.returncode != 0:
        stages["reconstruction_validation"]["status"] = "Failed"
        _save_colmap_stages(project_id, stages, "failed", 0, total_images, 0, "", "No sparse model produced.")
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError("Insufficient camera overlap or reconstruction quality. No sparse model was produced.")

    # Copy database.db and sparse/0 back to C: SSD project storage
    subprocess.run(
        ["wsl", "-d", WSL_DISTRO, "--", "bash", "-c", f"cp -f '{wsl_db}' '{wsl_final_colmap}/database.db' && cp -rf '{model_0_wsl}' '{wsl_final_colmap}/sparse/' && rm -rf '{wsl_work}'"],
        check=True,
    )
    model_0 = sparse_dir / "0"
    wsl_m0 = windows_to_wsl_path(model_0)
    res = subprocess.run(
        ["wsl", "-d", WSL_DISTRO, "--", "env", "QT_QPA_PLATFORM=offscreen", "colmap", "model_analyzer", "--path", wsl_m0],
        capture_output=True, text=True, timeout=60,
    )
    analyzer_out = (res.stdout or "") + "\n" + (res.stderr or "")
    _update_job(job_id, log_line=analyzer_out)

    reg_match = re.search(r"Registered images:\s*(\d+)", analyzer_out)
    pts_match = re.search(r"Points:\s*(\d+)", analyzer_out)
    registered = int(reg_match.group(1)) if reg_match else 0
    sparse_pts = int(pts_match.group(1)) if pts_match else 0

    if registered < 3 or sparse_pts < 50:
        stages["reconstruction_validation"]["status"] = "Failed"
        _save_colmap_stages(project_id, stages, "failed", registered, total_images, sparse_pts, str(model_0), "Too few registered images or sparse points.")
        _set_project_status(project_id, "Failed", prep_status="Failed", colmap_status="Failed")
        raise RuntimeError(f"Insufficient camera overlap or reconstruction quality (registered {registered}/{total_images}, points {sparse_pts}).")

    stages["reconstruction_validation"]["status"] = "Completed"
    stages["reconstruction_validation"]["completed_at"] = now_iso()
    _save_colmap_stages(project_id, stages, "success", registered, total_images, sparse_pts, str(model_0), "")
    _set_project_status(project_id, "Ready for Training", prep_status="Completed", colmap_status="Completed")
    _update_job(job_id, stage="MATCHING SUCCESSFUL", progress=1.0, log_line=f"Registered {registered}/{total_images} images, {sparse_pts} sparse points.")
    _create_notification(
        project_id=project_id,
        ntype="dataset_ready",
        title="Your dataset is ready for training!",
        message="Dataset preparation and COLMAP reconstruction completed successfully. Your project is ready for Gaussian Splatting training.",
        action_label="Configure Training",
        action_url=f"/projects/{project_id}?configure=1",
    )


def handle_prepare_dataset(job_id: str, project_id: str, params: dict):
    """Phase 1 combined workflow: Quality Analysis -> COLMAP Reconstruction -> Wait for User."""
    handle_analyze_dataset(job_id, project_id, params)
    handle_colmap_match(job_id, project_id, params)


def _auto_align_ply(ply_path: Path, cameras_json: Path):
    """Align trained 3DGS PLY upright using camera up-vectors and center on ground plane."""
    try:
        if not cameras_json.exists() or not ply_path.exists():
            return
        cams = json.loads(cameras_json.read_text(encoding="utf-8"))
        if not cams:
            return
        ups = []
        for c in cams:
            R = np.array(c.get("rotation", []), dtype=np.float64)
            if R.shape == (3, 3):
                # COLMAP camera Y-axis points down; -R[:, 1] is world up
                ups.append(-R[:, 1])
        if not ups:
            return
        up = np.mean(ups, axis=0)
        norm = np.linalg.norm(up)
        if norm < 1e-6:
            return
        up /= norm
        target = np.array([0.0, -1.0, 0.0], dtype=np.float64)
        v = np.cross(up, target)
        c_dot = float(np.dot(up, target))
        if np.linalg.norm(v) < 1e-6:
            rot_mat = np.eye(3, dtype=np.float64) if c_dot > 0 else np.diag([1.0, -1.0, -1.0])
        else:
            vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]], dtype=np.float64)
            rot_mat = np.eye(3) + vx + (vx @ vx) * (1.0 / (1.0 + c_dot))

        raw = ply_path.read_bytes()
        marker = b"end_header\n"
        idx = raw.find(marker)
        if idx == -1:
            return
        header = raw[: idx + len(marker)]
        header_txt = header.decode("ascii", errors="ignore")
        m_vert = re.search(r"element vertex (\d+)", header_txt)
        if not m_vert:
            return
        n_verts = int(m_vert.group(1))
        props = [l for l in header_txt.splitlines() if l.startswith("property float ")]
        n_props = len(props)
        if n_props < 3:
            return
        body = np.frombuffer(raw[idx + len(marker) :], dtype=np.float32).copy()
        if body.size != n_verts * n_props:
            return
        pts = body.reshape((n_verts, n_props))
        xyz = pts[:, :3].astype(np.float64) @ rot_mat.T
        # Center X/Z at median and place 5th-percentile Y on ground plane
        xyz[:, 0] -= np.median(xyz[:, 0])
        xyz[:, 2] -= np.median(xyz[:, 2])
        xyz[:, 1] -= np.percentile(xyz[:, 1], 5)
        pts[:, :3] = xyz.astype(np.float32)
        ply_path.write_bytes(header + pts.tobytes())
    except Exception:
        pass


def handle_fastgs_train(job_id: str, project_id: str, params: dict):
    _set_project_status(project_id, "Training")
    dirs = ensure_project_dirs(project_id)
    iterations = int(params.get("iterations", 5000))
    resolution = int(params.get("resolution", 2))
    preset = params.get("preset", "balanced")
    data_device = params.get("data_device", "cpu")
    ckpt_interval = int(params.get("checkpoint_interval", 2500))

    # Prepare FastGS dataset layout via colmap image_undistorter (ensures PINHOLE camera model)
    ds_root = dirs["root"] / "fastgs_dataset"
    if not (ds_root / "sparse" / "0" / "images.bin").exists():
        if ds_root.exists():
            shutil.rmtree(ds_root)
        ds_root.mkdir(parents=True, exist_ok=True)
        wsl_raw_img = windows_to_wsl_path(dirs["dataset_images"])
        wsl_raw_sparse = windows_to_wsl_path(dirs["colmap_sparse"] / "0")
        wsl_ds_tmp = f"/tmp/splatspace_undistort_{project_id}"
        _update_job(job_id, stage="Undistorting images for FastGS (PINHOLE)", progress=0.01, log_line="Running colmap image_undistorter")
        rc_u = _run_wsl_streaming(job_id, [
            "bash", "-c",
            f"rm -rf '{wsl_ds_tmp}' && mkdir -p '{wsl_ds_tmp}' && QT_QPA_PLATFORM=offscreen colmap image_undistorter --image_path '{wsl_raw_img}' --input_path '{wsl_raw_sparse}' --output_path '{wsl_ds_tmp}' --output_type COLMAP --max_image_size 1600 && mkdir -p '{windows_to_wsl_path(ds_root)}/sparse/0' && cp -rf '{wsl_ds_tmp}/images' '{windows_to_wsl_path(ds_root)}/' && cp -rf '{wsl_ds_tmp}/sparse/.' '{windows_to_wsl_path(ds_root)}/sparse/0/' && rm -rf '{wsl_ds_tmp}'"
        ])
        if rc_u != 0:
            raise RuntimeError(f"COLMAP image_undistorter failed with exit code {rc_u}")

    out_dir = dirs["output_original"]
    wsl_ds = windows_to_wsl_path(ds_root)
    wsl_out = windows_to_wsl_path(out_dir)

    start_dt = datetime.now(timezone.utc)
    db = SessionLocal()
    run = TrainingRun(
        project_id=project_id,
        status="running",
        iterations=iterations,
        completed_iterations=0,
        preset=preset,
        resolution=resolution,
        start_time=start_dt,
        output_path=str(out_dir),
        configuration_json=json.dumps(params),
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    run_id = run.id
    db.close()

    _update_job(job_id, stage="Starting FastGS training", progress=0.01, log_line=f"FastGS train.py -s {wsl_ds} -m {wsl_out} --iterations {iterations} -r {resolution} --data_device {data_device}")

    start_ts = time.time()
    iter_re = re.compile(r"(\d+)\s*/\s*(\d+)")
    last_db_iter = 0

    def on_train_line(line: str):
        nonlocal last_db_iter
        m = iter_re.search(line)
        prog = None
        extra = {}
        if m:
            cur = int(m.group(1))
            tot = max(1, int(m.group(2)))
            prog = cur / tot
            elapsed = max(0.1, time.time() - start_ts)
            eta = (elapsed / max(1, cur)) * (tot - cur) if cur > 0 else None
            extra = {"completed_iterations": cur, "total_iterations": tot, "elapsed_seconds": round(elapsed, 1), "eta_seconds": round(eta, 1) if eta else None}
            if cur - last_db_iter >= 100 or cur == tot:
                last_db_iter = cur
                db2 = SessionLocal()
                try:
                    tr2 = db2.query(TrainingRun).filter(TrainingRun.id == run_id).first()
                    if tr2:
                        tr2.completed_iterations = cur
                        tr2.elapsed_seconds = round(elapsed, 1)
                        db2.commit()
                finally:
                    db2.close()
        _update_job(job_id, stage="Training FastGS", progress=prog, log_line=line, extra=extra)

    step_save = max(250, iterations // 4)
    save_iters = sorted(set(list(range(step_save, iterations, step_save)) + [iterations]))
    rc = _run_wsl_streaming(
        job_id,
        [
            FASTGS_PYTHON,
            f"{FASTGS_DIR}/train.py",
            "-s", wsl_ds,
            "-m", wsl_out,
            "--iterations", str(iterations),
            "-r", str(resolution),
            "--data_device", data_device,
            "--save_iterations", *[str(i) for i in save_iters],
            "--checkpoint_iterations", str(ckpt_interval),
        ],
        on_line=on_train_line,
    )
    elapsed_total = round(time.time() - start_ts, 2)
    if rc != 0:
        db = SessionLocal()
        try:
            tr = db.query(TrainingRun).filter(TrainingRun.id == run_id).first()
            if tr:
                tr.status = "failed"
                tr.end_time = datetime.now(timezone.utc)
                tr.elapsed_seconds = elapsed_total
                tr.error_message = f"FastGS exited with code {rc}"
                db.commit()
        finally:
            db.close()
        raise RuntimeError(f"FastGS training failed with exit code {rc}")

    ply_path = out_dir / "point_cloud" / f"iteration_{iterations}" / "point_cloud.ply"
    if not ply_path.exists() or ply_path.stat().st_size == 0:
        raise RuntimeError(f"Training finished but valid PLY not found at {ply_path}")

    _auto_align_ply(ply_path, out_dir / "cameras.json")

    db = SessionLocal()
    try:
        tr = db.query(TrainingRun).filter(TrainingRun.id == run_id).first()
        if tr:
            tr.status = "completed"
            tr.completed_iterations = iterations
            tr.end_time = datetime.now(timezone.utc)
            tr.elapsed_seconds = elapsed_total
            tr.ply_path = str(ply_path)
            db.commit()
        db.add(Scene(
            project_id=project_id,
            original_ply_path=str(ply_path),
        ))
        db.commit()
    finally:
        db.close()

    _set_project_status(project_id, "Ready to edit")
    _update_job(job_id, stage="TRAINING COMPLETED", progress=1.0, log_line=f"PLY saved at {ply_path} ({ply_path.stat().st_size} bytes)")
    _create_notification(
        project_id=project_id,
        ntype="training_completed",
        title="Training Completed Successfully!",
        message="Your Gaussian Splatting model is ready to view.",
        action_label="Open 3D Viewer",
        action_url=f"/projects/{project_id}/editor",
    )


def handle_render_360(job_id: str, project_id: str, params: dict):
    dirs = ensure_project_dirs(project_id)
    iteration = int(params.get("iteration", 5000))
    ds_root = dirs["root"] / "fastgs_dataset"
    out_dir = dirs["output_original"]
    wsl_ds = windows_to_wsl_path(ds_root)
    wsl_out = windows_to_wsl_path(out_dir)

    _update_job(job_id, stage="Rendering 360-degree frames", progress=0.1, log_line="Running render_360_smooth.py")
    rc = _run_wsl_streaming(
        job_id,
        [
            FASTGS_PYTHON,
            f"{FASTGS_DIR}/render_360_smooth.py",
            "-m", wsl_out,
            "-s", wsl_ds,
            "--iteration", str(iteration),
        ],
    )
    if rc != 0:
        raise RuntimeError(f"360 render failed with exit code {rc}")
    _update_job(job_id, stage="360-degree render complete", progress=1.0, log_line="360 render finished.")


def register_pipeline_handlers():
    job_worker.register_handler("extract_frames", handle_extract_frames)
    job_worker.register_handler("analyze_dataset", handle_analyze_dataset)
    job_worker.register_handler("colmap_match", handle_colmap_match)
    job_worker.register_handler("prepare_dataset", handle_prepare_dataset)
    job_worker.register_handler("fastgs_train", handle_fastgs_train)
    job_worker.register_handler("render_360", handle_render_360)
