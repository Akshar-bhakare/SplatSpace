"use client";

import { useEffect, useState } from "react";
import { AppShell } from "../../components/AppShell";
import { apiFetch } from "../../lib/api";

interface HardwareInfo {
  gpu?: { name: string; vram_used_mb: number; vram_total_mb: number };
  ram_available_gb: number;
  ram_total_gb: number;
  disk_free_gb: number;
  paths?: { wsl_distro: string; fastgs_dir: string; fastgs_python: string; storage_dir: string };
}

export default function SettingsPage() {
  const [hw, setHw] = useState<HardwareInfo | null>(null);

  useEffect(() => {
    apiFetch<HardwareInfo>("/api/system/hardware").then(setHw).catch(() => {});
  }, []);

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto space-y-5">
        <div>
          <h1 className="text-base font-semibold text-white">Settings &amp; Hardware</h1>
          <p className="text-xs text-[#9ca3af]">Verified local environment and C: SSD storage configuration</p>
        </div>

        <div className="border border-[#232730] rounded bg-[#15181e] p-4 space-y-3 text-xs">
          <div className="font-semibold text-white">Hardware</div>
          <div className="grid grid-cols-2 gap-3 text-[#9ca3af]">
            <div>GPU: <span className="text-white">{hw?.gpu?.name || "..."}</span></div>
            <div>VRAM: <span className="text-white">{hw?.gpu ? `${hw.gpu.vram_used_mb} / ${hw.gpu.vram_total_mb} MB` : "..."}</span></div>
            <div>System RAM: <span className="text-white">{hw ? `${hw.ram_available_gb} / ${hw.ram_total_gb} GB free` : "..."}</span></div>
            <div>C: Disk Free: <span className="text-white">{hw ? `${hw.disk_free_gb} GB` : "..."}</span></div>
          </div>
        </div>

        <div className="border border-[#232730] rounded bg-[#15181e] p-4 space-y-2 text-xs">
          <div className="font-semibold text-white">Configured Paths</div>
          <div className="space-y-1.5 text-[#9ca3af]">
            <div>WSL Distro: <code className="text-white">{hw?.paths?.wsl_distro || "..."}</code></div>
            <div>FastGS Repo: <code className="text-white">{hw?.paths?.fastgs_dir || "..."}</code></div>
            <div>FastGS Python: <code className="text-white">{hw?.paths?.fastgs_python || "..."}</code></div>
            <div>Storage Root: <code className="text-white">{hw?.paths?.storage_dir || "..."}</code></div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
