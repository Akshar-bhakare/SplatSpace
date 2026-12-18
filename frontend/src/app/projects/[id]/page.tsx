"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Film,
  Play,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { AppShell } from "../../../components/AppShell";
import { Sparkline } from "../../../components/Sparkline";
import { TerminalConsole } from "../../../components/TerminalConsole";
import { API_BASE, WS_BASE, apiFetch } from "../../../lib/api";

interface ColmapStage {
  label: string;
  status: string;
}

interface ProjectPayload {
  project?: { id: string; name: string; status: string; image_count: number; has_splat: boolean };
  viewer_ply_path?: string;
  analysis?: {
    total_images: number;
    usable_images: number;
    accepted_images?: number;
    warning_images?: number;
    rejected_images?: number;
    overall_quality?: "Passed" | "Warning" | "Failed";
    warnings?: string[];
  };
  reconstruction?: {
    status: string;
    registered_images: number;
    total_images: number;
    sparse_points: number;
    stages?: Record<string, ColmapStage>;
    error_message?: string;
  };
  training?: {
    status: string;
    iterations: number;
    completed_iterations: number;
    preset?: string;
    resolution?: number;
    elapsed_seconds?: number;
    ply_path?: string;
    error_message?: string;
  };
  scene?: { original_ply_path?: string };
}

interface MediaItem {
  id: string;
  filename: string;
  media_type: string;
  file_size: number;
  status: string;
  thumbnail_url?: string;
  metadata?: { duration?: number; width?: number; height?: number; fps?: number; flag?: string | null; sharpness?: number };
}

interface JobItem {
  id: string;
  type: string;
  status: string;
  progress: number;
  current_stage: string;
  error?: string;
}

const ITERATION_PRESETS = [1000, 3000, 5000, 7000, 10000];
const QUALITY_PRESETS = [
  { id: "fast_preview", label: "Fast Preview", resolution: 4, desc: "-r 4 (Quarter Res)" },
  { id: "balanced", label: "Balanced", resolution: 2, desc: "-r 2 (GTX 1650 Default)" },
  { id: "high_quality", label: "High Quality", resolution: 1, desc: "-r 1 (Full Res)" },
] as const;

export default function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const [data, setData] = useState<ProjectPayload | null>(null);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [colmapLogs, setColmapLogs] = useState<string>("");
  const [trainLogs, setTrainLogs] = useState<string>("");
  const [openAcc, setOpenAcc] = useState<Record<string, boolean>>({
    ingest: true,
    colmap: true,
    config: false,
    train: false,
    viewer: false,
  });
  const [trainTab, setTrainTab] = useState<"output" | "metrics">("output");
  const [frameCount, setFrameCount] = useState(60);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");

  // Training Config state
  const [iterations, setIterations] = useState(5000);
  const [preset, setPreset] = useState<"fast_preview" | "balanced" | "high_quality">("balanced");
  const [resolution, setResolution] = useState(2);
  const [startingTrain, setStartingTrain] = useState(false);
  const [trainErr, setTrainErr] = useState("");

  // Live metrics from WebSocket
  const [liveIter, setLiveIter] = useState<{ cur: number; tot: number; elapsed?: number } | null>(null);
  const [lossSeries, setLossSeries] = useState<number[]>([]);
  const [psnrSeries, setPsnrSeries] = useState<number[]>([]);
  const [speedSeries, setSpeedSeries] = useState<number[]>([]);
  const [webgpuMissing, setWebgpuMissing] = useState(false);
  const [viewerFullscreen, setViewerFullscreen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const parseTrainingMetrics = useCallback((text: string) => {
    const losses: number[] = [];
    const psnrs: number[] = [];
    const speeds: number[] = [];
    for (const line of text.split("\n")) {
      const lm = line.match(/Loss[=:]\s*([0-9.]+)/i);
      if (lm) losses.push(parseFloat(lm[1]));
      const pm = line.match(/PSNR[=:]\s*([0-9.]+)/i);
      if (pm) psnrs.push(parseFloat(pm[1]));
      const sm = line.match(/([0-9.]+)\s*it\/s/i);
      if (sm) speeds.push(parseFloat(sm[1]));
    }
    if (losses.length) setLossSeries(losses.slice(-40));
    if (psnrs.length) setPsnrSeries(psnrs.slice(-40));
    if (speeds.length) setSpeedSeries(speeds.slice(-40));
  }, []);

  // Draggable split-pane state (left pipeline % width on lg+ screens)
  const [splitPct, setSplitPct] = useState<number>(48);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("splatspace_split_pct") : null;
    if (saved) {
      const n = Number(saved);
      if (n >= 25 && n <= 75) setSplitPct(n);
    }
  }, []);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      const container = document.getElementById("split-workspace");
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(25, Math.min(75, Math.round(pct * 10) / 10));
      setSplitPct(clamped);
    };
    const onUp = () => {
      setIsDragging(false);
      localStorage.setItem("splatspace_split_pct", String(splitPct));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isDragging, splitPct]);

  const loadAll = useCallback(() => {
    apiFetch<ProjectPayload>(`/api/projects/${id}`).then(setData).catch(() => {});
    apiFetch<{ items: MediaItem[] }>(`/api/projects/${id}/media?page=1&page_size=200`)
      .then((res) => setMedia(res.items || []))
      .catch(() => {});
    apiFetch<JobItem[]>(`/api/projects/${id}/jobs`)
      .then((j) => {
        setJobs(j);
        const cj = j.find((x) => x.type === "colmap_match" || x.type === "prepare_dataset");
        const tj = j.find((x) => x.type === "fastgs_train");
        if (cj) {
          apiFetch<{ logs?: string }>(`/api/jobs/${cj.id}/logs`)
            .then((l) => setColmapLogs(l.logs || ""))
            .catch(() => {});
        }
        if (tj) {
          apiFetch<{ logs?: string }>(`/api/jobs/${tj.id}/logs`)
            .then((l) => {
              const txt = l.logs || "";
              setTrainLogs(txt);
              parseTrainingMetrics(txt);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [id, parseTrainingMetrics]);

  useEffect(() => {
    if (typeof navigator !== "undefined" && !("gpu" in navigator)) {
      setWebgpuMissing(true);
    }
    if (searchParams.get("configure") === "1") {
      setOpenAcc((prev) => ({ ...prev, config: true }));
    }
  }, [searchParams]);

  useEffect(() => {
    loadAll();
    const ws = new WebSocket(`${WS_BASE}/ws/jobs`);
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.project_id === id) {
          if (msg.completed_iterations !== undefined && msg.total_iterations) {
            setLiveIter({ cur: msg.completed_iterations, tot: msg.total_iterations, elapsed: msg.elapsed_seconds });
          }
          if (msg.log) {
            if (msg.type === "fastgs_train") {
              setTrainLogs((prev) => (prev + "\n" + msg.log).slice(-25000));
              const lm = String(msg.log).match(/Loss[=:]\s*([0-9.]+)/i);
              if (lm) setLossSeries((p) => [...p.slice(-39), parseFloat(lm[1])]);
              const pm = String(msg.log).match(/PSNR[=:]\s*([0-9.]+)/i);
              if (pm) setPsnrSeries((p) => [...p.slice(-39), parseFloat(pm[1])]);
              const sm = String(msg.log).match(/([0-9.]+)\s*it\/s/i);
              if (sm) setSpeedSeries((p) => [...p.slice(-39), parseFloat(sm[1])]);
            } else if (msg.type === "colmap_match" || msg.type === "prepare_dataset") {
              setColmapLogs((prev) => (prev + "\n" + msg.log).slice(-25000));
            }
          }
          loadAll();
        }
      } catch {}
    };
    return () => ws.close();
  }, [id, loadAll]);

  const toggle = (key: string) => setOpenAcc((p) => ({ ...p, [key]: !p[key] }));

  const uploadImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadMsg(`Uploading ${files.length} image(s)...`);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await apiFetch<{ uploaded: unknown[]; failed: unknown[] }>(`/api/projects/${id}/media/images`, {
        method: "POST",
        body: fd,
      });
      setUploadMsg(`Uploaded ${res.uploaded.length} image(s).`);
      loadAll();
    } catch (e: unknown) {
      setUploadMsg(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const uploadVideo = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setUploadMsg("Uploading video...");
    try {
      const fd = new FormData();
      fd.append("file", files[0]);
      await apiFetch(`/api/projects/${id}/media/video`, { method: "POST", body: fd });
      setUploadMsg("Video uploaded.");
      loadAll();
    } finally {
      setUploading(false);
    }
  };

  const startPreparation = async () => {
    await apiFetch(`/api/projects/${id}/prepare`, { method: "POST" });
    setOpenAcc((p) => ({ ...p, ingest: false, colmap: true }));
    loadAll();
  };

  const handleStartTraining = async () => {
    if (iterations < 100 || iterations > 30000) {
      setTrainErr("Iterations must be between 100 and 30,000.");
      return;
    }
    setTrainErr("");
    setStartingTrain(true);
    try {
      await apiFetch(`/api/projects/${id}/train`, {
        method: "POST",
        body: JSON.stringify({
          iterations,
          preset,
          resolution,
          checkpoint_interval: Math.min(iterations, 2500),
          data_device: "cpu",
          output_name: "scene_splat",
        }),
      });
      setOpenAcc((p) => ({ ...p, config: false, train: true }));
      loadAll();
    } catch (e: unknown) {
      setTrainErr(e instanceof Error ? e.message : "Failed to start training");
    } finally {
      setStartingTrain(false);
    }
  };

  const imageItems = media.filter((m) => m.media_type !== "video");
  const videoAsset = media.find((m) => m.media_type === "video");
  const datasetSizeMb = (imageItems.reduce((a, m) => a + (m.file_size || 0), 0) / (1024 * 1024)).toFixed(1);
  const activeJob = jobs.find((j) => j.status === "Running" || j.status === "Queued");
  const colmapJob = jobs.find((j) => j.type === "colmap_match" || j.type === "prepare_dataset");
  const trainJob = jobs.find((j) => j.type === "fastgs_train");

  const reconReady = data?.reconstruction?.status === "success";
  const hasPly = Boolean(data?.scene?.original_ply_path);
  const plyUrl = `${API_BASE}/api/projects/${id}/ply`;
  // Memoize editorSrc by original_ply_path so WebSocket/polling updates never reload/flicker the iframe
  const stableViewerPath = data?.viewer_ply_path || "";
  const editorSrc = useMemo(() => {
    if (!hasPly) return "";
    const target = stableViewerPath ? `${API_BASE}${stableViewerPath}` : `${API_BASE}/api/projects/${id}/scene.ply`;
    return `/supersplat/index.html?load=${encodeURIComponent(target)}`;
  }, [hasPly, id, data?.scene?.original_ply_path]);

  const headerPill =
    activeJob?.type === "fastgs_train"
      ? "TRAINING"
      : activeJob
      ? "RECONSTRUCTING"
      : hasPly
      ? "READY"
      : reconReady
      ? "READY FOR TRAINING"
      : "IDLE";

  return (
    <AppShell projectName={data?.project?.name || id} statusPill={headerPill}>
      <div
        id="split-workspace"
        className={`flex flex-col lg:flex-row items-start gap-4 lg:gap-0 ${isDragging ? "select-none cursor-col-resize" : ""}`}
      >
        {/* LEFT COLUMN: Vercel-Style Collapsible Pipeline */}
        <div
          className="w-full lg:pr-3 space-y-3 min-w-0"
          style={{ flexBasis: `${splitPct}%`, flexShrink: 0, flexGrow: 0 }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <div>
              <h1 className="text-lg font-semibold text-[#FAFAFA] tracking-tight">{data?.project?.name || "Loading..."}</h1>
              <p className="text-xs text-[#A1A1AA]">
                {imageItems.length} images &bull; {datasetSizeMb} MB &bull; Status: {data?.project?.status || "..."}
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                disabled={imageItems.length < 3 || Boolean(activeJob)}
                onClick={startPreparation}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#FAFAFA] hover:bg-[#e4e4e7] text-[#09090B] font-medium disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5 fill-current" /> Prepare Dataset
              </button>
            </div>
          </div>

          {/* 1. Dataset Ingest & Quality Check */}
          <div className="rounded-md border border-[#27272A] bg-[#111113] overflow-hidden">
            <button
              type="button"
              onClick={() => toggle("ingest")}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#161619]"
            >
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#FAFAFA] flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${imageItems.length >= 3 ? "bg-[#10b981]" : "bg-[#52525b]"}`} />
                  Dataset Ingest &amp; Quality Check
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {imageItems.length} images &bull; {datasetSizeMb} MB
                  {data?.analysis ? ` • OpenCV Quality: ${data.analysis.overall_quality || "Passed"} (${data.analysis.accepted_images ?? data.analysis.usable_images} accepted)` : ""}
                </div>
              </div>
              {openAcc.ingest ? <ChevronDown className="w-4 h-4 text-[#A1A1AA]" /> : <ChevronRight className="w-4 h-4 text-[#A1A1AA]" />}
            </button>

            {openAcc.ingest && (
              <div className="p-4 border-t border-[#27272A] space-y-4 text-xs">
                {uploadMsg && <div className="text-[#60a5fa]">{uploadMsg}</div>}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="border border-dashed border-[#27272A] rounded p-4 bg-[#09090B] hover:border-[#3b82f6] cursor-pointer flex flex-col items-center gap-1.5">
                    <Upload className="w-4 h-4 text-[#3b82f6]" />
                    <span className="font-medium text-[#FAFAFA]">{uploading ? "Uploading..." : "Upload Images (JPG, PNG, WEBP)"}</span>
                    <input type="file" multiple accept=".jpg,.jpeg,.png,.webp" className="hidden" onChange={(e) => uploadImages(e.target.files)} />
                  </label>
                  <label className="border border-dashed border-[#27272A] rounded p-4 bg-[#09090B] hover:border-[#3b82f6] cursor-pointer flex flex-col items-center gap-1.5">
                    <Film className="w-4 h-4 text-[#3b82f6]" />
                    <span className="font-medium text-[#FAFAFA]">Upload Video (MP4, MOV, MKV)</span>
                    <input type="file" accept=".mp4,.mov,.mkv,.avi,.webm" className="hidden" onChange={(e) => uploadVideo(e.target.files)} />
                  </label>
                </div>

                {videoAsset && (
                  <div className="p-3 rounded border border-[#27272A] bg-[#09090B] flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[#A1A1AA]">
                      <span className="text-[#FAFAFA] font-medium">{videoAsset.filename}</span> ({videoAsset.metadata?.duration}s)
                    </div>
                    <div className="flex items-center gap-2">
                      <input type="number" min={5} max={1000} value={frameCount} onChange={(e) => setFrameCount(Number(e.target.value))} className="w-20 px-2 py-1 rounded bg-[#111113] border border-[#27272A] text-white" />
                      <button
                        onClick={() => apiFetch(`/api/projects/${id}/extract-frames`, { method: "POST", body: JSON.stringify({ video_id: videoAsset.id, frame_count: frameCount }) }).then(loadAll)}
                        className="px-2.5 py-1 rounded bg-[#2563eb] text-white font-medium"
                      >
                        Extract Frames
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2 max-h-56 overflow-y-auto pr-1">
                  {imageItems.map((m) => (
                    <div key={m.id} className="relative group border border-[#27272A] rounded overflow-hidden bg-[#09090B]">
                      {m.thumbnail_url && <img src={`${API_BASE}${m.thumbnail_url}`} alt={m.filename} className="w-full h-16 object-cover" />}
                      <span className={`absolute top-1 left-1 px-1 py-0.5 rounded text-[9px] font-mono ${m.metadata?.flag ? "bg-[#f59e0b]/90 text-black" : "bg-black/75 text-[#34d399]"}`}>
                        {m.metadata?.flag || "Sharp"}
                      </span>
                      <button
                        onClick={() => apiFetch(`/api/projects/${id}/media/${m.id}`, { method: "DELETE" }).then(loadAll)}
                        className="absolute top-1 right-1 p-0.5 rounded bg-black/80 text-[#f87171] opacity-0 group-hover:opacity-100"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 2. COLMAP Camera Reconstruction */}
          <div className="rounded-md border border-[#27272A] bg-[#111113] overflow-hidden">
            <button
              type="button"
              onClick={() => toggle("colmap")}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#161619]"
            >
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#FAFAFA] flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${
                    data?.reconstruction?.status === "success"
                      ? "bg-[#10b981]"
                      : colmapJob?.status === "Running"
                      ? "bg-[#3b82f6] animate-pulse"
                      : data?.reconstruction?.status === "failed"
                      ? "bg-[#ef4444]"
                      : "bg-[#52525b]"
                  }`} />
                  COLMAP Camera Reconstruction
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {data?.reconstruction?.status === "success"
                    ? `Completed • ${data.reconstruction.registered_images}/${data.reconstruction.total_images} cameras • ${data.reconstruction.sparse_points.toLocaleString()} sparse points`
                    : colmapJob?.status === "Running"
                    ? `Running • ${Math.round((colmapJob.progress || 0) * 100)}% • ${colmapJob.current_stage}`
                    : data?.reconstruction?.status === "failed"
                    ? `Failed • ${data.reconstruction.error_message}`
                    : "Not Started"}
                </div>
              </div>
              {openAcc.colmap ? <ChevronDown className="w-4 h-4 text-[#A1A1AA]" /> : <ChevronRight className="w-4 h-4 text-[#A1A1AA]" />}
            </button>

            {openAcc.colmap && (
              <div className="p-4 border-t border-[#27272A] space-y-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-[#A1A1AA]">SIFT max_image_size=1600 &bull; num_threads=2 &bull; Linux ext4 DB</span>
                  <button
                    type="button"
                    disabled={Boolean(activeJob)}
                    onClick={() => apiFetch(`/api/projects/${id}/match-images`, { method: "POST" }).then(loadAll)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded border border-[#27272A] bg-[#18181b] hover:bg-[#27272A] text-[#FAFAFA] disabled:opacity-40"
                  >
                    <RotateCcw className="w-3 h-3" /> Re-run COLMAP
                  </button>
                </div>
                <TerminalConsole
                  title="WSL2 Ubuntu / COLMAP CLI Console"
                  command={colmapJob?.current_stage || "colmap"}
                  logs={colmapLogs}
                  progress={colmapJob?.progress}
                  progressLabel={colmapJob?.current_stage}
                />
              </div>
            )}
          </div>

          {/* 3. FastGS Training Configuration (Manual Gate) */}
          <div className="rounded-md border border-[#27272A] bg-[#111113] overflow-hidden">
            <button
              type="button"
              onClick={() => toggle("config")}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#161619]"
            >
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#FAFAFA] flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${hasPly ? "bg-[#10b981]" : reconReady ? "bg-[#3b82f6]" : "bg-[#52525b]"}`} />
                  FastGS Training Configuration
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {reconReady ? "Ready • Configure 100–30,000 iterations & resolution" : "Waiting for COLMAP"}
                </div>
              </div>
              {openAcc.config ? <ChevronDown className="w-4 h-4 text-[#A1A1AA]" /> : <ChevronRight className="w-4 h-4 text-[#A1A1AA]" />}
            </button>

            {openAcc.config && (
              <div className="p-4 border-t border-[#27272A] space-y-4 text-xs">
                <div className="space-y-1.5">
                  <div className="text-[#FAFAFA] font-medium">Iterations (100–30,000)</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ITERATION_PRESETS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setIterations(n)}
                        className={`px-2.5 py-1 rounded border font-mono ${
                          iterations === n ? "bg-[#2563eb] border-[#3b82f6] text-white" : "bg-[#09090B] border-[#27272A] text-[#A1A1AA]"
                        }`}
                      >
                        {n.toLocaleString()}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={100}
                      max={30000}
                      value={iterations}
                      onChange={(e) => setIterations(Number(e.target.value))}
                      className="w-24 px-2 py-1 rounded bg-[#09090B] border border-[#27272A] text-white font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {QUALITY_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setPreset(p.id);
                        setResolution(p.resolution);
                      }}
                      className={`p-2.5 rounded border text-left ${
                        preset === p.id ? "border-[#3b82f6] bg-[#172133]" : "border-[#27272A] bg-[#09090B]"
                      }`}
                    >
                      <div className="font-medium text-[#FAFAFA]">{p.label}</div>
                      <div className="text-[10px] text-[#A1A1AA]">{p.desc}</div>
                    </button>
                  ))}
                </div>

                {trainErr && <div className="text-[#f87171]">{trainErr}</div>}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!reconReady || startingTrain || Boolean(activeJob)}
                    onClick={handleStartTraining}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-medium disabled:opacity-40"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" /> {startingTrain ? "Starting..." : "Start Training"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 4. FastGS 3D Gaussian Splatting Training */}
          <div className="rounded-md border border-[#27272A] bg-[#111113] overflow-hidden">
            <button
              type="button"
              onClick={() => toggle("train")}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-[#161619]"
            >
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#FAFAFA] flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${
                    data?.training?.status === "completed"
                      ? "bg-[#10b981]"
                      : trainJob?.status === "Running"
                      ? "bg-[#3b82f6] animate-pulse"
                      : "bg-[#52525b]"
                  }`} />
                  FastGS 3D Gaussian Splatting Training
                </div>
                <div className="text-[11px] text-[#A1A1AA] font-mono">
                  {trainJob?.status === "Running"
                    ? `Iter ${liveIter?.cur ?? data?.training?.completed_iterations ?? 0} / ${liveIter?.tot ?? data?.training?.iterations ?? iterations} • ${Math.round((trainJob.progress || 0) * 100)}%`
                    : data?.training?.status === "completed"
                    ? `Completed ${data.training.iterations.toLocaleString()} iterations in ${Math.round(data.training.elapsed_seconds || 0)}s`
                    : "Pending • Waiting for Start Training"}
                </div>
              </div>
              {openAcc.train ? <ChevronDown className="w-4 h-4 text-[#A1A1AA]" /> : <ChevronRight className="w-4 h-4 text-[#A1A1AA]" />}
            </button>

            {openAcc.train && (
              <div className="p-4 border-t border-[#27272A] space-y-3">
                <div className="flex gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setTrainTab("output")}
                    className={`px-2.5 py-1 rounded ${trainTab === "output" ? "bg-[#27272A] text-white" : "text-[#A1A1AA]"}`}
                  >
                    Live Output
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrainTab("metrics")}
                    className={`px-2.5 py-1 rounded ${trainTab === "metrics" ? "bg-[#27272A] text-white" : "text-[#A1A1AA]"}`}
                  >
                    Metrics
                  </button>
                </div>

                {trainTab === "output" ? (
                  <TerminalConsole
                    title="WSL2 Ubuntu / FastGS PyTorch CLI Console"
                    command={`train.py -r ${resolution}`}
                    logs={trainLogs}
                    progress={trainJob?.progress}
                    progressLabel={liveIter ? `${liveIter.cur}/${liveIter.tot} iters` : undefined}
                  />
                ) : null}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Sparkline
                    label="Loss"
                    values={lossSeries}
                    color="#38bdf8"
                    currentValue={lossSeries.length ? lossSeries[lossSeries.length - 1].toFixed(4) : "—"}
                  />
                  <Sparkline
                    label={psnrSeries.length ? "PSNR" : "Throughput"}
                    values={psnrSeries.length ? psnrSeries : speedSeries}
                    color="#34d399"
                    currentValue={
                      psnrSeries.length
                        ? `${psnrSeries[psnrSeries.length - 1].toFixed(2)} dB`
                        : speedSeries.length
                        ? `${speedSeries[speedSeries.length - 1].toFixed(1)} it/s`
                        : "—"
                    }
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* DRAGGABLE RESIZE HANDLE (lg+ screens) */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize • Double-click to reset"
          onMouseDown={() => setIsDragging(true)}
          onDoubleClick={() => {
            setSplitPct(48);
            localStorage.setItem("splatspace_split_pct", "48");
          }}
          className="hidden lg:flex w-2.5 self-stretch cursor-col-resize items-center justify-center group shrink-0"
        >
          <div className={`w-0.5 h-16 rounded-full transition-colors ${isDragging ? "bg-[#3b82f6]" : "bg-[#27272A] group-hover:bg-[#52525b]"}`} />
        </div>

        {/* RIGHT COLUMN: Contextual Sticky Panel */}
        <div className="w-full lg:flex-1 lg:pl-2 lg:sticky lg:top-0 space-y-3 min-w-0">
          {!hasPly ? (
            <div className="rounded-md border border-[#27272A] bg-[#111113] p-4 space-y-3 text-xs">
              <div className="font-semibold text-[#FAFAFA]">Reconstruction Status</div>
              <div className="h-44 rounded border border-[#27272A] bg-[#09090B] flex flex-col items-center justify-center text-center p-4 space-y-1.5">
                <Box className="w-7 h-7 text-[#3b82f6]" />
                <div className="text-[#FAFAFA] font-medium">
                  {reconReady ? "Sparse Point Cloud Ready" : "Awaiting Sparse Reconstruction"}
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {reconReady
                    ? `${data?.reconstruction?.registered_images}/${data?.reconstruction?.total_images} cameras • ${data?.reconstruction?.sparse_points.toLocaleString()} points`
                    : "Run Prepare Dataset to extract features and estimate camera poses."}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                <div className="p-2.5 rounded border border-[#27272A] bg-[#09090B]">
                  <div className="text-[#A1A1AA]">Registered</div>
                  <div className="text-[#FAFAFA] font-semibold mt-0.5">
                    {data?.reconstruction ? `${data.reconstruction.registered_images}/${data.reconstruction.total_images}` : "—"}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-[#27272A] bg-[#09090B]">
                  <div className="text-[#A1A1AA]">Sparse Points</div>
                  <div className="text-[#FAFAFA] font-semibold mt-0.5">
                    {data?.reconstruction ? data.reconstruction.sparse_points.toLocaleString() : "—"}
                  </div>
                </div>
              </div>
              {activeJob && (
                <div className="text-[11px] font-mono text-[#A1A1AA]">WSL Job ID: <span className="text-[#FAFAFA]">{activeJob.id}</span></div>
              )}
            </div>
          ) : (
            <div className={viewerFullscreen ? "fixed inset-0 z-50 bg-[#09090B] flex flex-col text-xs" : "rounded-md border border-[#27272A] bg-[#111113] overflow-hidden text-xs"}>
              <div className="px-4 py-2.5 border-b border-[#27272A] flex items-center justify-between bg-[#111113]">
                <span className="font-semibold text-[#FAFAFA]">
                  {viewerFullscreen ? "SplatSpace Editor (Fullscreen)" : "Integrated SuperSplat 3D Viewer"}
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono text-[#34d399]">Live Preview</span>
                  {viewerFullscreen && (
                    <button
                      type="button"
                      onClick={() => setViewerFullscreen(false)}
                      className="px-2.5 py-1 rounded border border-[#27272A] bg-[#18181b] hover:bg-[#27272A] text-[#FAFAFA]"
                    >
                      Exit Fullscreen
                    </button>
                  )}
                </div>
              </div>

              {webgpuMissing ? (
                <div className="p-5 bg-[#09090B] space-y-3 text-xs">
                  <div className="flex items-center gap-2 text-[#fbbf24] font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    WebGPU requires <code>localhost</code>
                  </div>
                  <p className="text-[#A1A1AA] leading-relaxed">
                    SuperSplat uses WebGPU, which browsers disable on non-localhost HTTP IP addresses. Open this project on <code>localhost</code> to view and edit your 3D splat.
                  </p>
                  <a
                    href={`http://localhost:3000/projects/${id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563eb] text-white font-medium"
                  >
                    Switch to localhost:3000 <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              ) : (
                <div className={viewerFullscreen ? "relative flex-1 bg-[#050505]" : "relative h-[calc(100vh-11rem)] min-h-[500px] bg-[#050505]"}>
                  {editorSrc && (
                    <iframe
                      ref={iframeRef}
                      src={editorSrc}
                      title="Integrated SuperSplat Viewer"
                      className={`w-full h-full border-0 ${isDragging ? "pointer-events-none" : ""}`}
                    />
                  )}
                </div>
              )}

              <div className="p-3 border-t border-[#27272A] flex flex-wrap gap-2 bg-[#0c0c0e]">
                <a
                  href={plyUrl}
                  download
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA]"
                >
                  <Download className="w-3.5 h-3.5" /> Export PLY
                </a>
                <button
                  type="button"
                  onClick={() => apiFetch(`/api/projects/${id}/render-360`, { method: "POST", body: JSON.stringify({ iteration: data?.training?.iterations || 500 }) }).then(loadAll)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA]"
                >
                  <Film className="w-3.5 h-3.5" /> Render 360°
                </button>
                <button
                  type="button"
                  onClick={() => setViewerFullscreen((v) => !v)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#27272A] bg-[#18181b] hover:bg-[#27272A] text-[#FAFAFA] ml-auto"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> {viewerFullscreen ? "Exit Fullscreen" : "Open External SuperSplat"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
