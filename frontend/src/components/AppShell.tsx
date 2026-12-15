"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Box,
  ChevronDown,
  ChevronRight,
  Cpu,
  FolderKanban,
  ListTodo,
  LogOut,
  Search,
  Settings,
  Square,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { CommandPalette } from "./CommandPalette";
import { NotificationCenter } from "./NotificationCenter";

interface Telemetry {
  gpu: { name: string; vram_total_mb: number; vram_used_mb: number; utilization_gpu: number; temperature_gpu: number };
  cpu_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  active_count: number;
  queued_count: number;
  active_job_id: string | null;
  active_job_type: string | null;
}

interface SidebarProject {
  id: string;
  name: string;
  status: string;
}

function MiniGraph({ values, max = 100, color = "#10b981" }: { values: number[]; max?: number; color?: string }) {
  const pts = values.length > 1 ? values : [0, 0];
  const w = 44;
  const h = 18;
  const coords = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * w;
    const clamped = Math.max(0, Math.min(max, v));
    const y = h - 1 - (clamped / (max || 1)) * (h - 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `0,${h} ${coords.join(" ")} ${w},${h}`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-11 h-4.5 rounded-sm bg-[#09090B] border border-[#27272A]/80 shrink-0">
      <polygon points={area} fill={color} fillOpacity="0.18" />
      <polyline fill="none" stroke={color} strokeWidth="1.4" points={coords.join(" ")} />
    </svg>
  );
}

export function AppShell({
  children,
  projectName,
  statusPill,
}: {
  children: React.ReactNode;
  projectName?: string;
  statusPill?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<{ username: string } | null>(null);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [projects, setProjects] = useState<SidebarProject[]>([]);
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [gpuHist, setGpuHist] = useState<number[]>([0, 0]);
  const [vramHist, setVramHist] = useState<number[]>([0, 0]);
  const [cpuHist, setCpuHist] = useState<number[]>([0, 0]);
  const [ramHist, setRamHist] = useState<number[]>([0, 0]);
  const isProjectRoute = pathname.startsWith("/projects/");
  const isCollapsed = isProjectRoute && !sidebarHovered;

  useEffect(() => {
    apiFetch<{ username: string }>("/api/auth/me")
      .then(setUser)
      .catch(() => router.push("/login"));

    apiFetch<SidebarProject[]>("/api/projects").then(setProjects).catch(() => {});

    const loadTelemetry = () => {
      apiFetch<Telemetry>("/api/system/telemetry")
        .then((d) => {
          setTelemetry(d);
          const vPct = d.gpu.vram_total_mb > 0 ? (d.gpu.vram_used_mb / d.gpu.vram_total_mb) * 100 : 0;
          const rPct = d.ram_total_gb > 0 ? (d.ram_used_gb / d.ram_total_gb) * 100 : 0;
          setGpuHist((p) => [...p.slice(-23), d.gpu.utilization_gpu]);
          setVramHist((p) => [...p.slice(-23), vPct]);
          setCpuHist((p) => [...p.slice(-23), d.cpu_percent]);
          setRamHist((p) => [...p.slice(-23), rPct]);
        })
        .catch(() => {});
    };
    loadTelemetry();
    const t = setInterval(loadTelemetry, 2000);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setSwitcherOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [router]);

  const handleLogout = async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  };

  const handleStopActive = async () => {
    if (!telemetry?.active_job_id) return;
    await apiFetch(`/api/jobs/${telemetry.active_job_id}/cancel`, { method: "POST" }).catch(() => {});
  };

  const vramUsedGb = telemetry ? (telemetry.gpu.vram_used_mb / 1024).toFixed(1) : "0.0";
  const vramTotalGb = telemetry ? (telemetry.gpu.vram_total_mb / 1024).toFixed(1) : "4.0";
  const vramPct = telemetry && telemetry.gpu.vram_total_mb > 0
    ? Math.min(100, Math.round((telemetry.gpu.vram_used_mb / telemetry.gpu.vram_total_mb) * 100))
    : 0;

  const pillText = statusPill || (telemetry?.active_count ? "PROCESSING" : "IDLE");
  const pillStyle =
    pillText === "TRAINING" || pillText === "RECONSTRUCTING" || pillText === "PROCESSING"
      ? "border-[#3b82f6]/50 bg-[#172133] text-[#60a5fa]"
      : pillText === "READY" || pillText === "READY FOR TRAINING"
      ? "border-[#10b981]/50 bg-[#12241d] text-[#34d399]"
      : "border-[#27272A] bg-[#18181b] text-[#a1a1aa]";

  return (
    <div className="h-screen overflow-hidden bg-[#09090B] text-[#FAFAFA] flex">
      {/* Left Sidebar (shrinks to icon rail on project pages, expands on hover) */}
      <div className={`${isProjectRoute ? "w-14" : "w-60"} shrink-0 relative z-40`}>
        <aside
          onMouseEnter={() => setSidebarHovered(true)}
          onMouseLeave={() => setSidebarHovered(false)}
          className={`h-screen border-r border-[#27272A] bg-[#0c0c0e] flex flex-col transition-all duration-200 ${
            isProjectRoute ? "fixed top-0 left-0 shadow-2xl" : "w-60"
          } ${isCollapsed ? "w-14" : "w-60"}`}
        >
          <Link href="/" className="h-14 px-3.5 border-b border-[#27272A] flex items-center gap-2.5 overflow-hidden hover:bg-[#141417]">
            <div className="w-7 h-7 shrink-0 rounded bg-[#18181b] border border-[#27272A] flex items-center justify-center">
              <Box className="w-3.5 h-3.5 text-[#3b82f6]" />
            </div>
            {!isCollapsed && (
              <span className="text-sm font-semibold tracking-tight text-[#FAFAFA] whitespace-nowrap">SplatSpace</span>
            )}
          </Link>

          <nav className="flex-1 p-2 space-y-1 overflow-y-auto overflow-x-hidden text-xs">
            <div>
              {isCollapsed ? (
                <Link
                  href="/"
                  title="Projects"
                  className="flex items-center justify-center p-2.5 rounded text-[#FAFAFA] bg-[#18181b]"
                >
                  <FolderKanban className="w-4 h-4" />
                </Link>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setProjectsOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded text-[#a1a1aa] hover:text-[#FAFAFA] hover:bg-[#141417]"
                  >
                    <span className="flex items-center gap-2 font-medium whitespace-nowrap">
                      <FolderKanban className="w-3.5 h-3.5 shrink-0" /> Projects
                    </span>
                    {projectsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  </button>
                  {projectsOpen && (
                    <div className="mt-1 ml-3 pl-2.5 border-l border-[#27272A] space-y-0.5">
                      <Link
                        href="/"
                        className={`block px-2 py-1.5 rounded truncate ${
                          pathname === "/" ? "bg-[#18181b] text-[#FAFAFA] font-medium" : "text-[#a1a1aa] hover:text-[#FAFAFA]"
                        }`}
                      >
                        All Projects
                      </Link>
                      {projects.slice(0, 8).map((p) => {
                        const active = pathname.startsWith(`/projects/${p.id}`);
                        return (
                          <Link
                            key={p.id}
                            href={`/projects/${p.id}`}
                            className={`block px-2 py-1.5 rounded truncate ${
                              active ? "bg-[#18181b] text-[#FAFAFA] font-medium" : "text-[#a1a1aa] hover:text-[#FAFAFA]"
                            }`}
                          >
                            {p.name}
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>

            <Link
              href="/queue"
              title="Processing Queue"
              className={`flex items-center ${isCollapsed ? "justify-center p-2.5" : "gap-2 px-2.5 py-2"} rounded font-medium ${
                pathname.startsWith("/queue") ? "bg-[#18181b] text-[#FAFAFA]" : "text-[#a1a1aa] hover:text-[#FAFAFA] hover:bg-[#141417]"
              }`}
            >
              <ListTodo className="w-4 h-4 shrink-0" />
              {!isCollapsed && <span className="whitespace-nowrap">Processing Queue</span>}
            </Link>

            <Link
              href="/settings"
              title="System & WSL2"
              className={`flex items-center ${isCollapsed ? "justify-center p-2.5" : "gap-2 px-2.5 py-2"} rounded font-medium ${
                pathname.startsWith("/settings") ? "bg-[#18181b] text-[#FAFAFA]" : "text-[#a1a1aa] hover:text-[#FAFAFA] hover:bg-[#141417]"
              }`}
            >
              <Cpu className="w-4 h-4 shrink-0" />
              {!isCollapsed && <span className="whitespace-nowrap">System &amp; WSL2</span>}
            </Link>
          </nav>

          <div className="p-3 border-t border-[#27272A] space-y-2 overflow-hidden">
            {!isCollapsed && (
              <div className="text-[10px] font-mono text-[#71717a] leading-relaxed">
                WSL2 Ubuntu &bull; COLMAP &bull; PyTorch 1.12 &bull; CUDA 11.6
              </div>
            )}
            <div className={`flex items-center ${isCollapsed ? "justify-center" : "justify-between"} text-xs text-[#a1a1aa]`}>
              {!isCollapsed && <span className="truncate">{user?.username || "cruzer"}</span>}
              <button
                onClick={handleLogout}
                title="Logout"
                className="p-1 rounded hover:bg-[#18181b] hover:text-[#FAFAFA]"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        {/* Top Telemetry Header */}
        <header className="min-h-14 px-5 py-2 border-b border-[#27272A] bg-[#0c0c0e] flex flex-wrap items-center justify-between gap-3">
          {/* Left: Clickable Breadcrumb + Project Switcher & Status Pill */}
          <div className="flex items-center gap-2 text-xs relative">
            <Link
              href="/"
              className="text-[#a1a1aa] hover:text-[#FAFAFA] font-medium transition-colors"
            >
              Workspace
            </Link>
            {projectName && (
              <>
                <span className="text-[#52525b]">/</span>
                <button
                  type="button"
                  onClick={() => setSwitcherOpen((v) => !v)}
                  className="flex items-center gap-1 text-[#FAFAFA] hover:text-[#60a5fa] font-medium truncate max-w-[180px]"
                >
                  <span className="truncate">{projectName}</span>
                  <ChevronDown className="w-3 h-3 text-[#71717a]" />
                </button>
                {switcherOpen && (
                  <div className="absolute top-7 left-16 w-56 bg-[#111113] border border-[#27272A] rounded-md shadow-xl z-50 p-1">
                    {projects.map((p) => (
                      <Link
                        key={p.id}
                        href={`/projects/${p.id}`}
                        onClick={() => setSwitcherOpen(false)}
                        className="block px-2.5 py-1.5 rounded text-xs text-[#FAFAFA] hover:bg-[#18181b] truncate"
                      >
                        {p.name}
                      </Link>
                    ))}
                    <div className="border-t border-[#27272A] my-1" />
                    <Link
                      href="/?create=1"
                      onClick={() => setSwitcherOpen(false)}
                      className="block px-2.5 py-1.5 rounded text-xs text-[#60a5fa] hover:bg-[#18181b]"
                    >
                      + New Project
                    </Link>
                  </div>
                )}
              </>
            )}
            <span className={`px-2 py-0.5 rounded-full border text-[10px] font-mono font-medium ${pillStyle}`}>
              {pillText}
            </span>
          </div>

          {/* Center: Real-Time Task-Manager-Style System Utilization Bar */}
          <div className="flex-1 max-w-4xl px-3 py-1.5 rounded border border-[#27272A] bg-[#111113] flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono">
            <div className="flex items-center gap-2">
              <MiniGraph values={vramHist} color={vramPct > 85 ? "#f59e0b" : "#10b981"} />
              <div>
                <div className="text-[#a1a1aa] text-[10px] leading-none">VRAM (GTX 1650)</div>
                <div className="text-[#FAFAFA] leading-tight">{vramUsedGb}/{vramTotalGb} GB</div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <MiniGraph values={gpuHist} color="#3b82f6" />
              <div>
                <div className="text-[#a1a1aa] text-[10px] leading-none">GPU • {telemetry?.gpu.temperature_gpu ?? 0}°C</div>
                <div className="text-[#FAFAFA] leading-tight">{telemetry?.gpu.utilization_gpu ?? 0}%</div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <MiniGraph values={cpuHist} color="#38bdf8" />
              <div>
                <div className="text-[#a1a1aa] text-[10px] leading-none">CPU</div>
                <div className="text-[#FAFAFA] leading-tight">{telemetry?.cpu_percent ?? 0}%</div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <MiniGraph values={ramHist} color="#a855f7" />
              <div>
                <div className="text-[#a1a1aa] text-[10px] leading-none">RAM</div>
                <div className="text-[#FAFAFA] leading-tight">{telemetry?.ram_used_gb ?? 0}/{telemetry?.ram_total_gb ?? 16} GB</div>
              </div>
            </div>

            <div className="pl-2 border-l border-[#27272A] text-[#a1a1aa]">
              Queue <span className="text-[#FAFAFA]">{telemetry?.active_count ?? 0} active, {telemetry?.queued_count ?? 0} queued</span>
            </div>
          </div>

          {/* Right: Quick Search (Ctrl+K), Contextual Stop, Bell, Settings */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-[11px] text-[#a1a1aa]"
              title="Command Palette (Ctrl+K)"
            >
              <Search className="w-3 h-3" />
              <span className="font-mono text-[10px]">Ctrl+K</span>
            </button>
            {telemetry?.active_job_id && (
              <button
                type="button"
                onClick={handleStopActive}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#ef4444]/50 bg-[#271517] hover:bg-[#3b1c1f] text-[#f87171] text-xs font-medium"
              >
                <Square className="w-3 h-3 fill-current" /> Stop Process
              </button>
            )}
            <NotificationCenter />
            <Link
              href="/settings"
              className="p-1.5 rounded hover:bg-[#18181b] text-[#a1a1aa] hover:text-[#FAFAFA]"
              title="Settings"
            >
              <Settings className="w-4 h-4" />
            </Link>
          </div>
        </header>

        <main className="flex-1 p-5 overflow-y-auto">{children}</main>
      </div>
      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} projects={projects} />
    </div>
  );
}
