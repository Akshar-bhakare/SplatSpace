import uuid
from datetime import datetime, timezone
from sqlalchemy import Column, String, Integer, Float, DateTime, ForeignKey, Text, Boolean
from sqlalchemy.orm import relationship
from .database import Base

def utcnow():
    return datetime.now(timezone.utc)

def new_id():
    return uuid.uuid4().hex[:12]

class User(Base):
    __tablename__ = "users"
    id = Column(String, primary_key=True, default=new_id)
    username = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow)

class Project(Base):
    __tablename__ = "projects"
    id = Column(String, primary_key=True, default=new_id)
    name = Column(String, nullable=False)
    description = Column(Text, default="")
    source_type = Column(String, default="images")  # images | video
    status = Column(String, default="Draft", index=True)
    prep_status = Column(String, default="Not Started")
    colmap_status = Column(String, default="Not Started")
    training_config_json = Column(Text, default="{}")
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)

    media_assets = relationship("MediaAsset", back_populates="project", cascade="all, delete-orphan")
    analyses = relationship("DatasetAnalysis", back_populates="project", cascade="all, delete-orphan")
    reconstructions = relationship("Reconstruction", back_populates="project", cascade="all, delete-orphan")
    training_runs = relationship("TrainingRun", back_populates="project", cascade="all, delete-orphan")
    jobs = relationship("Job", back_populates="project", cascade="all, delete-orphan")
    scenes = relationship("Scene", back_populates="project", cascade="all, delete-orphan")
    notifications = relationship("Notification", back_populates="project", cascade="all, delete-orphan")

class MediaAsset(Base):
    __tablename__ = "media_assets"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    filename = Column(String, nullable=False)
    original_path = Column(String, nullable=False)
    thumbnail_path = Column(String, default="")
    media_type = Column(String, nullable=False)  # image | video | extracted_frame
    file_size = Column(Integer, default=0)
    metadata_json = Column(Text, default="{}")
    status = Column(String, default="valid")  # valid | flagged | removed | invalid
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="media_assets")

class DatasetAnalysis(Base):
    __tablename__ = "dataset_analyses"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    total_images = Column(Integer, default=0)
    usable_images = Column(Integer, default=0)
    flagged_images = Column(Integer, default=0)
    report_json = Column(Text, default="{}")
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="analyses")

class Reconstruction(Base):
    __tablename__ = "reconstructions"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    status = Column(String, default="pending")  # pending | running | success | failed
    registered_images = Column(Integer, default=0)
    total_images = Column(Integer, default=0)
    verified_pairs = Column(Integer, default=0)
    sparse_points = Column(Integer, default=0)
    output_path = Column(String, default="")
    stages_json = Column(Text, default="{}")
    error_message = Column(Text, default="")
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="reconstructions")

class TrainingRun(Base):
    __tablename__ = "training_runs"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    status = Column(String, default="pending")
    iterations = Column(Integer, default=5000)
    completed_iterations = Column(Integer, default=0)
    preset = Column(String, default="balanced")
    resolution = Column(Integer, default=2)
    elapsed_seconds = Column(Float, default=0.0)
    start_time = Column(DateTime, nullable=True)
    end_time = Column(DateTime, nullable=True)
    output_path = Column(String, default="")
    ply_path = Column(String, default="")
    error_message = Column(Text, default="")
    configuration_json = Column(Text, default="{}")
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="training_runs")

class Job(Base):
    __tablename__ = "jobs"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    type = Column(String, nullable=False)
    status = Column(String, default="Queued", index=True)  # Queued | Running | Completed | Failed | Cancelled
    priority = Column(Integer, default=0)
    progress = Column(Float, default=0.0)
    current_stage = Column(String, default="Queued")
    logs_path = Column(String, default="")
    error = Column(Text, default="")
    params_json = Column(Text, default="{}")
    created_at = Column(DateTime, default=utcnow)
    started_at = Column(DateTime, nullable=True)
    completed_at = Column(DateTime, nullable=True)

    project = relationship("Project", back_populates="jobs")

class Scene(Base):
    __tablename__ = "scenes"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    original_ply_path = Column(String, default="")
    edited_scene_path = Column(String, default="")
    export_path = Column(String, default="")
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="scenes")

class Notification(Base):
    __tablename__ = "notifications"
    id = Column(String, primary_key=True, default=new_id)
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    type = Column(String, nullable=False)  # dataset_ready | training_completed | error
    title = Column(String, nullable=False)
    message = Column(Text, nullable=False)
    action_label = Column(String, default="")
    action_url = Column(String, default="")
    is_read = Column(Boolean, default=False)
    created_at = Column(DateTime, default=utcnow)

    project = relationship("Project", back_populates="notifications")
