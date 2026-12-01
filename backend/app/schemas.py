from datetime import datetime
from typing import Optional, List, Any
from pydantic import BaseModel, Field

class AuthRegister(BaseModel):
    username: str = Field(..., min_length=3, max_length=32)
    password: str = Field(..., min_length=6, max_length=128)

class AuthLogin(BaseModel):
    username: str
    password: str

class UserOut(BaseModel):
    id: str
    username: str
    created_at: datetime
    class Config:
        from_attributes = True

class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    source_type: str = "images"  # images | video

class ProjectUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    description: Optional[str] = None

class ProjectOut(BaseModel):
    id: str
    name: str
    description: str
    source_type: str
    status: str
    created_at: datetime
    updated_at: datetime
    image_count: int = 0
    dataset_size_bytes: int = 0
    has_splat: bool = False
    registered_images: int = 0
    total_images: int = 0
    sparse_points: int = 0
    recon_status: str = "pending"
    iterations: int = 0
    thumbnail_url: Optional[str] = None
    class Config:
        from_attributes = True

class ExtractFramesRequest(BaseModel):
    video_id: str
    frame_count: int = Field(..., ge=5, le=1000)
    sharpness_filter: bool = True

class TrainConfigRequest(BaseModel):
    iterations: int = Field(5000, ge=100, le=30000)
    preset: str = Field("balanced", pattern="^(fast_preview|balanced|high_quality)$")
    resolution: int = Field(2, ge=1, le=8)
    checkpoint_interval: int = Field(2500, ge=100, le=10000)
    data_device: str = Field("cpu", pattern="^(cpu|cuda)$")
    output_name: str = "scene_splat"

class TrainRequest(TrainConfigRequest):
    densify_until_iter: Optional[int] = None

class Render360Request(BaseModel):
    iteration: int = 5000

class JobOut(BaseModel):
    id: str
    project_id: str
    type: str
    status: str
    progress: float
    current_stage: str
    error: str
    created_at: datetime
    started_at: Optional[datetime]
    completed_at: Optional[datetime]
    class Config:
        from_attributes = True
