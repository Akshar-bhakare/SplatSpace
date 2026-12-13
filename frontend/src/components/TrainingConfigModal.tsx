"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Cpu, Play, X } from "lucide-react";
import { apiFetch } from "../lib/api";

interface TrainingConfigModalProps {
  open: boolean;
  projectId: string;
  projectName: string;
  imageCount: number;
  onClose: () => void;
  onStarted: () => void;
}

const ITERATION_PRESETS = [1000, 3000, 5000, 7000, 10000];

const QUALITY_PRESETS = [
  { id: "fast_preview", label: "Fast Preview", resolution: 4, data_device: "cpu", desc: "Quarter-res (-r 4), lowest VRAM" },
  { id: "balanced", label: "Balanced", resolution: 2, data_device: "cpu", desc: "Half-res (-r 2), GTX 1650 4 GB default" },
  { id: "high_quality", label: "High Quality", resolution: 1, data_device: "cpu", desc: "Full-res (-r 1), higher VRAM risk" },
] as const;

export function TrainingConfigModal({
  open,
  projectId,
  projectName,
  imageCount,
  onClose,
  onStarted,
}: TrainingConfigModalProps) {
  const [iterations, setIterations] = useState(5000);
  const [preset, setPreset] = useState<"fast_preview" | "balanced" | "high_quality">("balanced");
  const [resolution, setResolution] = useState(2);
  const [dataDevice] = useState<"cpu" | "cuda">("cpu");
  const [secPerIter, setSecPerIter] = useState<number | null>(null);
  const [gpu, setGpu] = useState<{ name: string; vram_total_mb: number; vram_used_mb: number } | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    apiFetch<{ config: { iterations: number; preset: "fast_preview" | "balanced" | "high_quality"; resolution: number }; sec_per_iter_estimate: number | null }>(
      `/api/projects/${projectId}/training-config`
    )
      .then((res) => {
        setIterations(res.config.iterations || 5000);
        setPreset(res.config.preset || "balanced");
        setResolution(res.config.resolution || 2);
        setSecPerIter(res.sec_per_iter_estimate);
      })
      .catch(() => {});

    apiFetch<{ gpu: { name: string; vram_total_mb: number; vram_used_mb: number } }>("/api/system/hardware")
      .then((hw) => setGpu(hw.gpu))
      .catch(() => {});
  }, [open, projectId]);

  if (!open) return null;

  const selectPreset = (id: "fast_preview" | "balanced" | "high_quality") => {
    setPreset(id);
    const found = QUALITY_PRESETS.find((p) => p.id === id);
    if (found) setResolution(found.resolution);
  };

  const vramAvailMb = gpu ? gpu.vram_total_mb - gpu.vram_used_mb : 0;
  const vramWarning = resolution === 1 && (!gpu || gpu.vram_total_mb <= 4500);
  const iterValid = Number.isInteger(iterations) && iterations >= 100 && iterations <= 30000;

  const estDisplay =
    secPerIter && iterValid
      ? `~${Math.max(1, Math.round((secPerIter * iterations) / 60))} min (${Math.round(secPerIter * iterations)}s)`
      : "Estimate unavailable";

  const handleStart = async () => {
    if (!iterValid) {
      setError("Iterations must be an integer between 100 and 30,000.");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      await apiFetch(`/api/projects/${projectId}/train`, {
        method: "POST",
        body: JSON.stringify({
          iterations,
          preset,
          resolution,
          checkpoint_interval: Math.min(iterations, 2500),
          data_device: dataDevice,
          output_name: "scene_splat",
        }),
      });
      onStarted();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to start training");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#161920] border border-[#2a303c] rounded-md shadow-2xl overflow-hidden text-xs">
        <div className="px-5 py-3.5 border-b border-[#232730] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Configure FastGS Training</h2>
          <button onClick={onClose} className="text-[#9ca3af] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {/* 1. Iterations */}
          <div className="space-y-2">
            <label className="block font-medium text-white">1. Number of Iterations</label>
            <div className="flex flex-wrap gap-1.5">
              {ITERATION_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setIterations(n)}
                  className={`px-2.5 py-1.5 rounded border text-xs font-medium transition-colors ${
                    iterations === n
                      ? "bg-[#2563eb] border-[#3b82f6] text-white"
                      : "bg-[#111317] border-[#2a303c] text-[#9ca3af] hover:text-white"
                  }`}
                >
                  {n.toLocaleString()}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <span className="text-[#9ca3af]">Custom (100–30,000):</span>
              <input
                type="number"
                min={100}
                max={30000}
                step={100}
                value={iterations}
                onChange={(e) => setIterations(Number(e.target.value))}
                className="w-28 px-2.5 py-1 bg-[#111317] border border-[#2a303c] rounded text-white focus:outline-none focus:border-[#3b82f6]"
              />
            </div>
          </div>

          {/* 2. Training Quality Preset */}
          <div className="space-y-2">
            <label className="block font-medium text-white">2. Training Quality</label>
            <div className="grid grid-cols-3 gap-2">
              {QUALITY_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => selectPreset(p.id)}
                  className={`p-2.5 rounded border text-left transition-colors ${
                    preset === p.id
                      ? "bg-[#1d283a] border-[#3b82f6] text-white"
                      : "bg-[#111317] border-[#2a303c] text-[#9ca3af] hover:text-white"
                  }`}
                >
                  <div className="font-medium text-white">{p.label}</div>
                  <div className="text-[10px] text-[#9ca3af] mt-0.5">{p.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* 3. GPU Information */}
          <div className="p-3 rounded bg-[#111317] border border-[#232730] space-y-1.5">
            <div className="flex items-center gap-1.5 font-medium text-white">
              <Cpu className="w-3.5 h-3.5 text-[#3b82f6]" /> GPU &amp; Memory
            </div>
            <div className="text-[#9ca3af]">
              Detected GPU: <span className="text-white">{gpu?.name || "Checking..."}</span>
              {gpu && gpu.vram_total_mb > 0 && (
                <> &bull; Available VRAM: <span className="text-white">{vramAvailMb} / {gpu.vram_total_mb} MB</span></>
              )}
            </div>
            <div className="text-[#9ca3af]">
              Resolution Downscale: <span className="text-white">-r {resolution}</span> &bull; Image Cache: <span className="text-white">{dataDevice}</span>
            </div>
            {vramWarning && (
              <div className="flex items-center gap-1.5 text-[#f59e0b] pt-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Full resolution (-r 1) may exceed 4 GB VRAM on GTX 1650. Balanced (-r 2) is safer.</span>
              </div>
            )}
          </div>

          {/* 4. Estimated Time & Summary */}
          <div className="p-3 rounded bg-[#111317] border border-[#232730] space-y-1">
            <div className="font-medium text-white mb-1">Configuration Summary</div>
            <div className="text-[#9ca3af]">Dataset: <span className="text-white">{projectName}</span> ({imageCount} images)</div>
            <div className="text-[#9ca3af]">Iterations: <span className="text-white">{iterations.toLocaleString()}</span> &bull; Preset: <span className="text-white">{QUALITY_PRESETS.find((p) => p.id === preset)?.label}</span></div>
            <div className="text-[#9ca3af]">Estimated Training Time: <span className="text-white">{estDisplay}</span></div>
          </div>

          {error && <div className="text-[#f87171]">{error}</div>}
        </div>

        <div className="px-5 py-3.5 border-t border-[#232730] flex justify-end gap-2 bg-[#13161b]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded bg-[#232730] hover:bg-[#2d333f] text-[#e5e7eb]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || !iterValid}
            onClick={handleStart}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-medium disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" /> {submitting ? "Starting..." : "Start Training"}
          </button>
        </div>
      </div>
    </div>
  );
}
