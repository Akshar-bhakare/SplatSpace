"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  FileText,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { AppShell } from "../../components/AppShell";
import { TerminalConsole } from "../../components/TerminalConsole";
import { WS_BASE, apiFetch } from "../../lib/api";

interface Job {
  id: string;
  project_id: string;
  type: string;
  status: string;
  progress: number;
  current_stage: string;
  error: string;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
}

interface ProjectSummary {
  id: string;
  name: string;
  has_splat: boolean;
}

function formatDuration(start?: string | null, end?: string | null) {
  if (!start) return "In queue";
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() : Date.now();
  const sec = Math.max(0, Math.round((e - s) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${m}m ${rem}s`;
}

export default function QueuePage() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [projectsMap, setProjectsMap] = useState<Record<string, ProjectSummary>>({});
  const [paused, setPaused] = useState(false);
  const [activeLogs, setActiveLogs] = useState("");
  const [showSpotlightLogs, setShowSpotlightLogs] = useState(true);
  const [tab, setTab] = useState<"all" | "active" | "completed" | "failed">("all");
  const [search, setSearch] = useState("");
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest">("newest");
  const [typeFilter, setTypeFilter] = useState("all");
  const [modalLogs, setModalLogs] = useState<{ jobId: string; text: string } | null>(null);

  const load = useCallback(() => {
    apiFetch<Job[]>("/api/jobs")
      .then((list) => {
        setJobs(list);
        const running = list.find((j) => j.status === "Running");
        if (running) {
          apiFetch<{ logs?: string }>(`/api/jobs/${running.id}/logs`)
            .then((l) => setActiveLogs(l.logs || ""))
            .catch(() => {});
        }
      })
      .catch(() => {});

    apiFetch<ProjectSummary[]>("/api/projects")
      .then((plist) => {
        const m: Record<string, ProjectSummary> = {};
        plist.forEach((p) => {
          m[p.id] = p;
        });
        setProjectsMap(m);
      })
      .catch(() => {});

    apiFetch<{ scheduler_paused?: boolean }>("/api/system/telemetry")
      .then((t) => setPaused(Boolean(t.scheduler_paused)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const ws = new WebSocket(`${WS_BASE}/ws/jobs`);
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.log) {
          setActiveLogs((prev) => (prev + "\n" + msg.log).slice(-25000));
        }
      } catch {}
      load();
    };
    const t = setInterval(load, 4000);
    return () => {
      ws.close();
      clearInterval(t);
    };
  }, [load]);

  const activeJob = jobs.find((j) => j.status === "Running");
  const queuedJobs = jobs.filter((j) => j.status === "Queued");
  const completedJobs = jobs.filter((j) => j.status === "Completed");
  const failedJobs = jobs.filter((j) => j.status === "Failed" || j.status === "Cancelled");

  const successRate =
    completedJobs.length + failedJobs.length > 0
      ? Math.round((completedJobs.length / (completedJobs.length + failedJobs.length)) * 100)
      : 100;

  const filtered = jobs
    .filter((j) => {
      if (tab === "active") return j.status === "Running" || j.status === "Queued";
      if (tab === "completed") return j.status === "Completed";
      if (tab === "failed") return j.status === "Failed" || j.status === "Cancelled";
      return true;
    })
    .filter((j) => (typeFilter === "all" ? true : j.type === typeFilter))
    .filter((j) => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      const pname = (projectsMap[j.project_id]?.name || j.project_id).toLowerCase();
      return (
        j.type.toLowerCase().includes(q) ||
        pname.includes(q) ||
        j.current_stage.toLowerCase().includes(q) ||
        (j.error || "").toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sortOrder === "newest" ? tb - ta : ta - tb;
    });

  const openLogsModal = async (jobId: string) => {
    const res = await apiFetch<{ logs?: string }>(`/api/jobs/${jobId}/logs`).catch(() => ({ logs: "" }));
    setModalLogs({ jobId, text: res.logs || "No logs recorded." });
  };

  return (
    <AppShell projectName="Processing Queue" statusPill={activeJob ? "PROCESSING" : paused ? "PAUSED" : "IDLE"}>
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Subheader */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-[#FAFAFA] tracking-tight">Processing Queue</h1>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Sequential GPU/CPU job execution &bull; 1 heavy task at a time &bull; SQLite job scheduler
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() =>
                apiFetch(paused ? "/api/jobs/scheduler/resume" : "/api/jobs/scheduler/pause", { method: "POST" }).then(load)
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA]"
            >
              {paused ? <Play className="w-3.5 h-3.5 text-[#34d399]" /> : <Pause className="w-3.5 h-3.5" />}
              {paused ? "Resume Scheduler" : "Pause Scheduler"}
            </button>
            <button
              type="button"
              onClick={() => apiFetch("/api/jobs/clear-failed", { method: "POST" }).then(load)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA]"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#f87171]" /> Clear Failed Jobs
            </button>
            <button
              type="button"
              onClick={load}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[#FAFAFA]"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Force Sync Queue
            </button>
          </div>
        </div>

        {/* 4 Queue KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-md border border-[#27272A] bg-[#111113] space-y-1">
            <div className="text-[11px] text-[#A1A1AA]">Active Job</div>
            <div className="text-sm font-semibold text-[#FAFAFA] font-mono flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${activeJob ? "bg-[#3b82f6] animate-pulse" : "bg-[#52525b]"}`} />
              {activeJob ? activeJob.type : "None"}
            </div>
            <div className="text-[11px] text-[#71717a] truncate">
              {activeJob
                ? `${projectsMap[activeJob.project_id]?.name || activeJob.project_id} • ${Math.round((activeJob.progress || 0) * 100)}%`
                : "Scheduler idle"}
            </div>
          </div>

          <div className="p-3.5 rounded-md border border-[#27272A] bg-[#111113] space-y-1">
            <div className="text-[11px] text-[#A1A1AA]">Queued Jobs</div>
            <div className="text-sm font-semibold text-[#FAFAFA] font-mono">{queuedJobs.length}</div>
            <div className="text-[11px] text-[#71717a] truncate">
              {queuedJobs[0]
                ? `Next: ${queuedJobs[0].type} (${projectsMap[queuedJobs[0].project_id]?.name || queuedJobs[0].project_id})`
                : "Queue empty"}
            </div>
          </div>

          <div className="p-3.5 rounded-md border border-[#27272A] bg-[#111113] space-y-1">
            <div className="text-[11px] text-[#A1A1AA]">Completed</div>
            <div className="text-sm font-semibold text-[#34d399] font-mono">{completedJobs.length}</div>
            <div className="text-[11px] text-[#71717a]">Success rate: {successRate}%</div>
          </div>

          <div className="p-3.5 rounded-md border border-[#27272A] bg-[#111113] space-y-1">
            <div className="text-[11px] text-[#A1A1AA]">Failed / Cancelled</div>
            <div className="text-sm font-semibold text-[#f87171] font-mono">{failedJobs.length}</div>
            <div className="text-[11px] text-[#71717a] truncate">
              {failedJobs[0]?.error ? `Last: ${failedJobs[0].error}` : "No recent failures"}
            </div>
          </div>
        </div>

        {/* Active Job Spotlight Banner */}
        {activeJob && (
          <div className="rounded-md border border-[#3b82f6]/50 bg-[#111113] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="px-2 py-0.5 rounded bg-[#172133] border border-[#3b82f6]/40 text-[#60a5fa] text-[10px] font-mono font-semibold">
                    CURRENTLY RUNNING
                  </span>
                  <span className="font-semibold text-[#FAFAFA] font-mono">{activeJob.type}</span>
                  <Link href={`/projects/${activeJob.project_id}`} className="text-[#60a5fa] hover:underline">
                    {projectsMap[activeJob.project_id]?.name || activeJob.project_id} ({activeJob.project_id})
                  </Link>
                  <span className="text-[#38bdf8] font-mono">● {Math.round((activeJob.progress || 0) * 100)}%</span>
                </div>
                <div className="text-[11px] text-[#A1A1AA] font-mono">
                  {activeJob.current_stage} &bull; {formatDuration(activeJob.started_at)} elapsed &bull; Job ID: {activeJob.id}
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => apiFetch(`/api/jobs/${activeJob.id}/cancel`, { method: "POST" }).then(load)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded border border-[#ef4444]/50 bg-[#271517] hover:bg-[#3b1c1f] text-[#f87171] font-medium"
                >
                  <XCircle className="w-3.5 h-3.5" /> Cancel Task
                </button>
                <button
                  type="button"
                  onClick={() => setShowSpotlightLogs((v) => !v)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded border border-[#27272A] bg-[#18181b] text-[#FAFAFA]"
                >
                  <FileText className="w-3.5 h-3.5" /> {showSpotlightLogs ? "Hide Console" : "View Raw Logs"}
                </button>
              </div>
            </div>

            <div className="w-full h-1.5 bg-[#18181b] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#2563eb] to-[#38bdf8] transition-all duration-300"
                style={{ width: `${Math.round((activeJob.progress || 0) * 100)}%` }}
              />
            </div>

            {showSpotlightLogs && (
              <TerminalConsole
                title="WSL2 Ubuntu / Live Stream"
                command={activeJob.type}
                logs={activeLogs}
                progress={activeJob.progress}
                progressLabel={activeJob.current_stage}
              />
            )}
          </div>
        )}

        {/* Tabs, Search & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-[#111113] border border-[#27272A] rounded-md p-1 text-xs">
            {(
              [
                { id: "all", label: `All Jobs (${jobs.length})` },
                { id: "active", label: `Active & Queued (${(activeJob ? 1 : 0) + queuedJobs.length})` },
                { id: "completed", label: `Completed (${completedJobs.length})` },
                { id: "failed", label: `Failed (${failedJobs.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1 rounded text-[11px] font-medium transition-colors ${
                  tab === t.id ? "bg-[#27272A] text-[#FAFAFA]" : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#71717a] absolute left-2.5 top-2.5" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by job, project, or stage..."
                className="pl-8 pr-3 py-1.5 bg-[#111113] border border-[#27272A] rounded-md text-[#FAFAFA] placeholder:text-[#71717a] w-60 focus:outline-none focus:border-[#3b82f6]"
              />
            </div>
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as "newest" | "oldest")}
              className="px-2.5 py-1.5 bg-[#111113] border border-[#27272A] rounded-md text-[#FAFAFA]"
            >
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 bg-[#111113] border border-[#27272A] rounded-md text-[#FAFAFA]"
            >
              <option value="all">All Job Types</option>
              <option value="prepare_dataset">prepare_dataset</option>
              <option value="colmap_match">colmap_match</option>
              <option value="fastgs_train">fastgs_train</option>
              <option value="extract_frames">extract_frames</option>
              <option value="render_360">render_360</option>
            </select>
          </div>
        </div>

        {/* High-Density Jobs Table */}
        <div className="border border-[#27272A] rounded-md bg-[#111113] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#27272A] text-[#A1A1AA] bg-[#0c0c0e]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Job</th>
                <th className="py-2.5 px-4 font-medium">Project</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium">Stage / Message</th>
                <th className="py-2.5 px-4 font-medium">Progress</th>
                <th className="py-2.5 px-4 font-medium">Duration</th>
                <th className="py-2.5 px-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#27272A]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#71717a]">No jobs match the current filter.</td>
                </tr>
              ) : (
                filtered.map((j) => {
                  const pct = Math.round((j.progress || 0) * 100);
                  const proj = projectsMap[j.project_id];
                  const badge =
                    j.status === "Running"
                      ? { cls: "border-[#3b82f6]/40 bg-[#172133] text-[#60a5fa]", icon: "● " }
                      : j.status === "Completed"
                      ? { cls: "border-[#10b981]/40 bg-[#12241d] text-[#34d399]", icon: "✓ " }
                      : j.status === "Queued"
                      ? { cls: "border-[#27272A] bg-[#18181b] text-[#A1A1AA]", icon: "● " }
                      : { cls: "border-[#ef4444]/40 bg-[#271517] text-[#f87171]", icon: "✕ " };
                  const barColor =
                    j.status === "Completed"
                      ? "bg-[#10b981]"
                      : j.status === "Running"
                      ? "bg-[#3b82f6]"
                      : j.status === "Failed"
                      ? "bg-[#ef4444]"
                      : "bg-[#52525b]";

                  return (
                    <tr key={j.id} className="hover:bg-[#161619]">
                      <td className="py-2.5 px-4 font-mono font-medium text-[#FAFAFA]">{j.type}</td>
                      <td className="py-2.5 px-4">
                        <Link href={`/projects/${j.project_id}`} className="text-[#FAFAFA] hover:text-[#60a5fa]">
                          {proj?.name || j.project_id}
                        </Link>
                        <span className="ml-1 text-[10px] font-mono text-[#71717a]">({j.project_id.slice(0, 6)})</span>
                      </td>
                      <td className="py-2.5 px-4">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono ${badge.cls}`}>
                          {badge.icon}{j.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-[#A1A1AA] max-w-xs truncate">{j.error || j.current_stage}</td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <div className="w-20 h-1.5 bg-[#18181b] rounded-full overflow-hidden">
                            <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                          </div>
                          <span className="font-mono text-[11px] text-[#A1A1AA]">{pct}%</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[#A1A1AA]">{formatDuration(j.started_at, j.completed_at)}</td>
                      <td className="py-2.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {(j.status === "Queued" || j.status === "Running") && (
                          <button
                            onClick={() => apiFetch(`/api/jobs/${j.id}/cancel`, { method: "POST" }).then(load)}
                            className="px-2 py-1 rounded border border-[#ef4444]/40 text-[#f87171] hover:bg-[#271517]"
                          >
                            Cancel
                          </button>
                        )}
                        {(j.status === "Failed" || j.status === "Cancelled") && (
                          <button
                            onClick={() => apiFetch(`/api/jobs/${j.id}/retry`, { method: "POST" }).then(load)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#27272A] bg-[#18181b] text-[#FAFAFA] hover:bg-[#27272A]"
                          >
                            <RotateCcw className="w-3 h-3" /> Retry
                          </button>
                        )}
                        <button
                          onClick={() => openLogsModal(j.id)}
                          className="px-2 py-1 rounded border border-[#27272A] bg-[#09090B] text-[#A1A1AA] hover:text-[#FAFAFA]"
                        >
                          Logs
                        </button>
                        {proj?.has_splat && j.status === "Completed" && (
                          <Link
                            href={`/projects/${j.project_id}/editor`}
                            className="px-2 py-1 rounded border border-[#10b981]/40 bg-[#12241d] text-[#34d399]"
                          >
                            View Splat
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Status */}
        <div className="rounded-md border border-[#27272A] bg-[#111113] px-4 py-2.5 text-[11px] font-mono text-[#71717a] flex items-center justify-between">
          <span>WSL2 Ubuntu &bull; SQLite Scheduler &bull; 1 concurrent task limit &bull; {paused ? "Scheduler paused" : "Queue service healthy"}</span>
          <span className="flex items-center gap-1 text-[#34d399]">
            <CheckCircle2 className="w-3.5 h-3.5" /> Ready
          </span>
        </div>
      </div>

      {/* Raw Log Modal */}
      {modalLogs && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-[#111113] border border-[#27272A] rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#27272A] flex items-center justify-between text-xs">
              <span className="font-mono text-[#FAFAFA]">Job Logs ({modalLogs.jobId})</span>
              <button onClick={() => setModalLogs(null)} className="text-[#A1A1AA] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3">
              <TerminalConsole title={`Job ${modalLogs.jobId}`} logs={modalLogs.text} />
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
