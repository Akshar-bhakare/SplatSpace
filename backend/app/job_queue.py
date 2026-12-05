import json
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, Optional
from .database import SessionLocal
from .models import Job, Project
from .storage import ensure_project_dirs
from .ws_manager import ws_manager

def utcnow():
    return datetime.now(timezone.utc)

class SequentialJobWorker:
    """Single-worker sequential queue: ensures at most one heavy/GPU job runs at a time."""

    def __init__(self):
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._active_lock = threading.Lock()
        self._active_job_id: Optional[str] = None
        self._active_process: Optional[subprocess.Popen] = None
        self._cancelled_jobs: set = set()
        self._paused: bool = False
        self._handlers: Dict[str, Callable] = {}

    def register_handler(self, job_type: str, handler: Callable):
        self._handlers[job_type] = handler

    def start(self):
        self._recover_interrupted_jobs()
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop_event.set()
        self._wake_event.set()
        if self._active_process and self._active_process.poll() is None:
            try:
                self._active_process.terminate()
            except Exception:
                pass

    def notify(self):
        self._wake_event.set()

    def is_busy(self) -> bool:
        return self._active_job_id is not None

    def is_paused(self) -> bool:
        return self._paused

    def set_paused(self, paused: bool):
        self._paused = paused
        if not paused:
            self.notify()

    def active_job_id(self) -> Optional[str]:
        return self._active_job_id

    def set_active_process(self, proc: Optional[subprocess.Popen]):
        with self._active_lock:
            self._active_process = proc

    def is_cancelled(self, job_id: str) -> bool:
        return job_id in self._cancelled_jobs

    def cancel_job(self, job_id: str) -> bool:
        self._cancelled_jobs.add(job_id)
        with self._active_lock:
            if self._active_job_id == job_id and self._active_process and self._active_process.poll() is None:
                try:
                    self._active_process.terminate()
                except Exception:
                    pass
                return True
        db = SessionLocal()
        try:
            job = db.query(Job).filter(Job.id == job_id).first()
            if job and job.status == "Queued":
                job.status = "Cancelled"
                job.current_stage = "Cancelled by user"
                job.completed_at = utcnow()
                db.commit()
                self._emit_job_update(job)
                return True
        finally:
            db.close()
        return False

    def _recover_interrupted_jobs(self):
        db = SessionLocal()
        try:
            running = db.query(Job).filter(Job.status == "Running").all()
            for j in running:
                j.status = "Failed"
                j.current_stage = "Interrupted by backend restart"
                j.error = "Backend restarted while job was running."
                j.completed_at = utcnow()
            db.commit()
        finally:
            db.close()

    def _emit_job_update(self, job: Job, extra: Optional[dict] = None):
        payload = {
            "event": "job_update",
            "job_id": job.id,
            "project_id": job.project_id,
            "type": job.type,
            "status": job.status,
            "progress": job.progress,
            "current_stage": job.current_stage,
            "error": job.error,
        }
        if extra:
            payload.update(extra)
        ws_manager.broadcast_sync(payload)

    def enqueue(self, project_id: str, job_type: str, params: dict = None) -> Job:
        dirs = ensure_project_dirs(project_id)
        db = SessionLocal()
        try:
            job = Job(
                project_id=project_id,
                type=job_type,
                status="Queued",
                progress=0.0,
                current_stage="Queued",
                params_json=json.dumps(params or {}),
            )
            db.add(job)
            db.commit()
            db.refresh(job)
            log_file = dirs["training_logs"] / f"job_{job.id}.log"
            log_file.write_text(f"[{utcnow().isoformat()}] Enqueued {job_type}\n", encoding="utf-8")
            job.logs_path = str(log_file)
            db.commit()
            db.refresh(job)
            self._emit_job_update(job)
            self.notify()
            return job
        finally:
            db.close()

    def _run_loop(self):
        while not self._stop_event.is_set():
            if self._paused:
                self._wake_event.wait(timeout=1.0)
                self._wake_event.clear()
                continue
            db = SessionLocal()
            job = None
            try:
                job = (
                    db.query(Job)
                    .filter(Job.status == "Queued")
                    .order_by(Job.priority.desc(), Job.created_at.asc())
                    .first()
                )
                if job:
                    self._active_job_id = job.id
                    job.status = "Running"
                    job.started_at = utcnow()
                    job.current_stage = f"Starting {job.type}"
                    db.commit()
                    db.refresh(job)
                    self._emit_job_update(job)
            finally:
                db.close()

            if not job:
                self._wake_event.wait(timeout=2.0)
                self._wake_event.clear()
                continue

            handler = self._handlers.get(job.type)
            try:
                if not handler:
                    raise RuntimeError(f"No handler registered for job type: {job.type}")
                handler(job.id, job.project_id, json.loads(job.params_json or "{}"))
                db = SessionLocal()
                try:
                    j = db.query(Job).filter(Job.id == job.id).first()
                    if j and j.status == "Running":
                        if self.is_cancelled(job.id):
                            j.status = "Cancelled"
                            j.current_stage = "Cancelled"
                        else:
                            j.status = "Completed"
                            j.progress = 1.0
                            j.current_stage = "Completed"
                        j.completed_at = utcnow()
                        db.commit()
                        db.refresh(j)
                        self._emit_job_update(j)
                finally:
                    db.close()
            except Exception as exc:
                db = SessionLocal()
                try:
                    j = db.query(Job).filter(Job.id == job.id).first()
                    if j:
                        if self.is_cancelled(job.id):
                            j.status = "Cancelled"
                            j.current_stage = "Cancelled"
                        else:
                            j.status = "Failed"
                            j.current_stage = "Failed"
                            j.error = str(exc)
                        j.completed_at = utcnow()
                        db.commit()
                        db.refresh(j)
                        self._emit_job_update(j)
                    p = db.query(Project).filter(Project.id == job.project_id).first()
                    if p and not self.is_cancelled(job.id):
                        p.status = "Failed"
                        db.commit()
                finally:
                    db.close()
            finally:
                self.set_active_process(None)
                self._active_job_id = None
                self._cancelled_jobs.discard(job.id)

job_worker = SequentialJobWorker()
