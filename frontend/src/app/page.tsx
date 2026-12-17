"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  FolderOpen,
  LayoutGrid,
  List,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { AppShell } from "../components/AppShell";
import { API_BASE, apiFetch } from "../lib/api";

interface Project {
  id: string;
  name: string;
  description: string;
  source_type: string;
  status: string;
  created_at: string;
  updated_at: string;
  image_count: number;
  dataset_size_bytes: number;
  has_splat: boolean;
  registered_images: number;
  total_images: number;
  sparse_points: number;
  recon_status: string;
  iterations: number;
  thumbnail_url?: string | null;
}

interface Telemetry {
  gpu: { utilization_gpu: number };
  active_count: number;
  queued_count: number;
}

interface JobSummary {
  id: string;
  project_id: string;
  type: string;
  status: string;
}

export default function WorkspacePage() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [lastJob, setLastJob] = useState<JobSummary | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "ready" | "running" | "failed">("all");
  const [sort, setSort] = useState("updated_at");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [sourceType, setSourceType] = useState("images");

  const load = useCallback(() => {
    const q = new URLSearchParams({ sort });
    if (search) q.set("search", search);
    apiFetch<Project[]>(`/api/projects?${q.toString()}`).then(setProjects).catch(() => {});
  }, [search, sort]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const loadStats = () => {
      apiFetch<Telemetry>("/api/system/telemetry").then(setTelemetry).catch(() => {});
      apiFetch<JobSummary[]>("/api/jobs").then((j) => {
        if (j.length > 0) setLastJob(j[0]);
      }).catch(() => {});
    };
    loadStats();
    const t = setInterval(loadStats, 4000);
    return () => clearInterval(t);
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await apiFetch<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name, description, source_type: "images" }),
    });
    setName("");
    setDescription("");
    setShowCreate(false);
    router.push(`/projects/${created.id}`);
  };

  const handleDelete = async (id: string, pname: string) => {
    if (!confirm(`Delete project "${pname}" and all its files?`)) return;
    await apiFetch(`/api/projects/${id}`, { method: "DELETE" });
    load();
  };

  const readyCount = projects.filter((p) => p.has_splat || p.status === "Ready to edit" || p.status === "Ready for Training").length;
  const runningCount = projects.filter((p) => ["Training", "Feature extraction", "Matching", "Reconstruction", "Preparing dataset"].includes(p.status)).length;
  const failedCount = projects.filter((p) => p.status === "Failed" || p.recon_status === "failed").length;

  const filtered = projects.filter((p) => {
    if (statusFilter === "ready") return p.has_splat || p.status === "Ready to edit" || p.status === "Ready for Training";
    if (statusFilter === "running") return ["Training", "Feature extraction", "Matching", "Reconstruction", "Preparing dataset"].includes(p.status);
    if (statusFilter === "failed") return p.status === "Failed" || p.recon_status === "failed";
    return true;
  });

  const gpuAvailPct = telemetry ? Math.max(0, 100 - telemetry.gpu.utilization_gpu) : 100;
  const engineState = telemetry?.active_count ? "Processing" : telemetry?.queued_count ? "Queued" : "Idle";

  return (
    <AppShell statusPill={engineState.toUpperCase()}>
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Project Overview Header & KPI Cards */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-[#FAFAFA] tracking-tight">Workspace</h1>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Manage 3D Gaussian Splatting reconstruction projects &bull; {projects.length} projects
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="px-3 py-2 rounded-md border border-[#27272A] bg-[#111113] text-xs">
              <div className="text-[10px] text-[#A1A1AA]">Total Projects</div>
              <div className="text-sm font-semibold text-[#FAFAFA] font-mono">{projects.length}</div>
            </div>
            <div className="px-3 py-2 rounded-md border border-[#27272A] bg-[#111113] text-xs">
              <div className="text-[10px] text-[#A1A1AA]">Reconstructed</div>
              <div className="text-sm font-semibold text-[#FAFAFA] font-mono">{readyCount}</div>
            </div>
            <div className="px-3 py-2 rounded-md border border-[#27272A] bg-[#111113] text-xs">
              <div className="text-[10px] text-[#A1A1AA]">WSL2 Engine</div>
              <div className="text-sm font-semibold text-[#34d399] flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> {engineState}
              </div>
            </div>
            <div className="px-3 py-2 rounded-md border border-[#27272A] bg-[#111113] text-xs">
              <div className="text-[10px] text-[#A1A1AA]">GPU Resource</div>
              <div className="text-sm font-semibold text-[#FAFAFA] font-mono">{gpuAvailPct}% Available</div>
            </div>

            <button
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#FAFAFA] hover:bg-[#e4e4e7] text-[#09090B] text-xs font-semibold transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> Create Project
            </button>
            <button
              onClick={() => {
                setSourceType("images");
                setShowCreate(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA] text-xs font-medium transition-colors"
            >
              <Upload className="w-3.5 h-3.5" /> Import Dataset
            </button>
          </div>
        </div>

        {/* Create Project Modal/Drawer */}
        {showCreate && (
          <form onSubmit={handleCreate} className="bg-[#111113] border border-[#27272A] rounded-md p-4 space-y-3">
            <div className="text-xs font-semibold text-[#FAFAFA]">New Reconstruction Project</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                required
                autoFocus
                placeholder="Project name (e.g., cooler_test_1)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-3 py-2 text-xs bg-[#09090B] border border-[#27272A] rounded text-[#FAFAFA] focus:outline-none focus:border-[#3b82f6]"
              />
              <input
                placeholder="Description (optional)"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="px-3 py-2 text-xs bg-[#09090B] border border-[#27272A] rounded text-[#FAFAFA] focus:outline-none focus:border-[#3b82f6]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-3 py-1.5 text-xs text-[#A1A1AA] hover:text-[#FAFAFA]"
              >
                Cancel
              </button>
              <button type="submit" className="px-3.5 py-1.5 text-xs bg-[#FAFAFA] text-[#09090B] font-semibold rounded">
                Create
              </button>
            </div>
          </form>
        )}

        {/* Search, Status Filters & View Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-[#71717a] absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects by name, status, dataset..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#111113] border border-[#27272A] rounded-md text-[#FAFAFA] placeholder:text-[#71717a] focus:outline-none focus:border-[#3b82f6]"
            />
          </div>

          <div className="flex items-center gap-1 bg-[#111113] border border-[#27272A] rounded-md p-1 text-xs">
            {(
              [
                { id: "all", label: "All Status" },
                { id: "ready", label: `Ready (${readyCount})` },
                { id: "running", label: `Running (${runningCount})` },
                { id: "failed", label: `Failed (${failedCount})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                  statusFilter === f.id ? "bg-[#27272A] text-[#FAFAFA]" : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="px-2.5 py-2 text-xs bg-[#111113] border border-[#27272A] rounded-md text-[#FAFAFA]"
          >
            <option value="updated_at">Last Modified</option>
            <option value="created_at">Created Date</option>
          </select>

          <div className="flex items-center bg-[#111113] border border-[#27272A] rounded-md p-1">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`p-1.5 rounded ${viewMode === "grid" ? "bg-[#27272A] text-[#FAFAFA]" : "text-[#A1A1AA]"}`}
              title="Grid View"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`p-1.5 rounded ${viewMode === "list" ? "bg-[#27272A] text-[#FAFAFA]" : "text-[#A1A1AA]"}`}
              title="List View"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Visual Project Grid / List */}
        {filtered.length === 0 ? (
          <div className="border border-[#27272A] rounded-md bg-[#111113] p-12 text-center text-xs text-[#71717a]">
            No projects match the current filter. Click <span className="text-[#FAFAFA]">+ Create Project</span> to start.
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filtered.map((p) => {
              const isFailed = p.status === "Failed" || p.recon_status === "failed";
              const sizeMb = (p.dataset_size_bytes / (1024 * 1024)).toFixed(1);
              const pill = p.has_splat
                ? { text: "Ready • 3D Splat", cls: "border-[#10b981]/40 bg-[#12241d] text-[#34d399]" }
                : isFailed
                ? { text: "Failed (COLMAP)", cls: "border-[#ef4444]/40 bg-[#271517] text-[#f87171]" }
                : { text: p.status, cls: "border-[#27272A] bg-[#18181b] text-[#A1A1AA]" };

              return (
                <div key={p.id} className="rounded-md border border-[#27272A] bg-[#111113] p-4 flex flex-col gap-3.5 hover:border-[#3f3f46] transition-colors">
                  {/* Card Header */}
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/projects/${p.id}`} className="text-sm font-semibold text-[#FAFAFA] hover:text-[#60a5fa] truncate">
                      {p.name}
                    </Link>
                    <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono shrink-0 ${pill.cls}`}>
                      ● {pill.text}
                    </span>
                  </div>

                  {/* Thumbnail + Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-center">
                    <div className="sm:col-span-5 h-32 rounded border border-[#27272A] bg-[#09090B] overflow-hidden relative flex items-center justify-center">
                      {p.thumbnail_url ? (
                        <img
                          src={`${API_BASE}${p.thumbnail_url}`}
                          alt={p.name}
                          className={`w-full h-full object-cover ${isFailed ? "opacity-40 grayscale" : ""}`}
                        />
                      ) : (
                        <Box className="w-7 h-7 text-[#3f3f46]" />
                      )}
                      {isFailed && (
                        <div className="absolute bottom-1.5 left-1.5 right-1.5 px-2 py-0.5 rounded bg-[#271517]/90 border border-[#ef4444]/40 text-[10px] text-[#f87171] flex items-center gap-1 truncate">
                          <AlertTriangle className="w-3 h-3 shrink-0" /> Reconstruction failed
                        </div>
                      )}
                    </div>

                    <div className="sm:col-span-7 space-y-1.5 text-xs">
                      <div className="text-[#A1A1AA]">
                        Dataset: <span className="text-[#FAFAFA] font-medium">{p.image_count} images ({sizeMb} MB)</span>
                      </div>
                      <div className="text-[#A1A1AA]">
                        COLMAP:{" "}
                        <span className="text-[#FAFAFA]">
                          {p.recon_status === "success"
                            ? `${p.registered_images}/${p.total_images} cameras • ${p.sparse_points.toLocaleString()} pts`
                            : p.recon_status === "failed"
                            ? "Failed at sparse mapping"
                            : "Not reconstructed"}
                        </span>
                      </div>
                      <div className="text-[#A1A1AA]">
                        FastGS:{" "}
                        <span className="text-[#FAFAFA]">
                          {p.iterations > 0 ? `${p.iterations.toLocaleString()} iterations` : "Not trained"}
                        </span>
                      </div>
                      <div className="text-[#A1A1AA]">
                        Updated: <span className="text-[#FAFAFA]">{new Date(p.updated_at).toLocaleString()}</span>
                      </div>
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="flex items-center gap-2 pt-1 border-t border-[#27272A]/70 text-xs">
                    <Link
                      href={`/projects/${p.id}`}
                      className="flex-1 text-center py-1.5 rounded border border-[#27272A] bg-[#18181b] hover:bg-[#27272A] text-[#FAFAFA] font-medium"
                    >
                      Open Workspace
                    </Link>
                    {p.has_splat ? (
                      <Link
                        href={`/projects/${p.id}/editor`}
                        className="flex-1 text-center py-1.5 rounded border border-[#27272A] bg-[#09090B] hover:bg-[#18181b] text-[#FAFAFA] font-medium"
                      >
                        View 3D Splat
                      </Link>
                    ) : (
                      <Link
                        href={`/projects/${p.id}`}
                        className="flex-1 text-center py-1.5 rounded border border-[#27272A] bg-[#09090B] hover:bg-[#18181b] text-[#A1A1AA] font-medium"
                      >
                        {isFailed ? "Check WSL Logs" : "Prepare Dataset"}
                      </Link>
                    )}
                    <button
                      onClick={() => handleDelete(p.id, p.name)}
                      title="Delete project"
                      className="p-1.5 rounded border border-[#27272A] bg-[#09090B] text-[#71717a] hover:text-[#f87171] hover:border-[#ef4444]/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="border border-[#27272A] rounded-md bg-[#111113] overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#27272A] text-[#A1A1AA] bg-[#0c0c0e]">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Project</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Images</th>
                  <th className="py-2.5 px-4 font-medium">COLMAP</th>
                  <th className="py-2.5 px-4 font-medium">Updated</th>
                  <th className="py-2.5 px-4 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#27272A]">
                {filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-[#161619]">
                    <td className="py-2.5 px-4 font-medium text-[#FAFAFA]">
                      <Link href={`/projects/${p.id}`} className="hover:text-[#60a5fa]">{p.name}</Link>
                    </td>
                    <td className="py-2.5 px-4 text-[#A1A1AA]">{p.status}</td>
                    <td className="py-2.5 px-4 text-[#A1A1AA]">{p.image_count}</td>
                    <td className="py-2.5 px-4 text-[#A1A1AA]">
                      {p.recon_status === "success" ? `${p.registered_images}/${p.total_images}` : "—"}
                    </td>
                    <td className="py-2.5 px-4 text-[#A1A1AA]">{new Date(p.updated_at).toLocaleDateString()}</td>
                    <td className="py-2.5 px-4 text-right space-x-2">
                      <Link href={`/projects/${p.id}`} className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#18181b] text-white">
                        <FolderOpen className="w-3 h-3" /> Open
                      </Link>
                      <button onClick={() => handleDelete(p.id, p.name)} className="text-[#71717a] hover:text-[#f87171]">
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer Activity Ticker */}
        <div className="rounded-md border border-[#27272A] bg-[#111113] px-4 py-2.5 text-xs font-mono text-[#A1A1AA] flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-[#FAFAFA] font-semibold">Recent System Activity:</span>{" "}
            WSL2 {engineState} &bull; {telemetry?.queued_count ?? 0} queued
            {lastJob ? ` • Last job '${lastJob.type}' (${lastJob.status})` : ""}
          </div>
          <Link href="/queue" className="text-[#60a5fa] hover:underline font-sans">
            View Queue &rarr;
          </Link>
        </div>
      </div>
    </AppShell>
  );
}
