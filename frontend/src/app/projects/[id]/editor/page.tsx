"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, Download, ExternalLink } from "lucide-react";
import { API_BASE, apiFetch } from "../../../../lib/api";

export default function ProjectEditorPage() {
  const params = useParams<{ id: string }>();
  const projectId = params.id;
  const plyUrl = `${API_BASE}/api/projects/${projectId}/ply`;
  const [editorSrc, setEditorSrc] = useState("");
  const [webgpuMissing, setWebgpuMissing] = useState(false);
  const [localhostUrl, setLocalhostUrl] = useState("");

  useEffect(() => {
    apiFetch<{ viewer_ply_path?: string }>(`/api/projects/${projectId}`)
      .then((d) => {
        const target = d.viewer_ply_path ? `${API_BASE}${d.viewer_ply_path}` : `${API_BASE}/api/projects/${projectId}/scene.ply`;
        setEditorSrc(`/supersplat/index.html?load=${encodeURIComponent(target)}`);
      })
      .catch(() => {
        setEditorSrc(`/supersplat/index.html?load=${encodeURIComponent(`${API_BASE}/api/projects/${projectId}/scene.ply`)}`);
      });
    const hasGpu = typeof navigator !== "undefined" && "gpu" in navigator;
    if (!hasGpu) {
      setWebgpuMissing(true);
      if (typeof window !== "undefined") {
        setLocalhostUrl(`http://localhost:${window.location.port || "3000"}/projects/${projectId}/editor`);
      }
    }
  }, [projectId]);

  return (
    <div className="h-screen w-screen bg-[#09090B] flex flex-col overflow-hidden text-[#FAFAFA]">
      <header className="h-11 px-4 border-b border-[#27272A] bg-[#0c0c0e] flex items-center justify-between text-xs">
        <div className="flex items-center gap-3">
          <Link href={`/projects/${projectId}`} className="flex items-center gap-1 text-[#a1a1aa] hover:text-white">
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Project
          </Link>
          <span className="text-[#27272A]">|</span>
          <span className="font-medium text-white">SplatSpace Editor (SuperSplat)</span>
        </div>
        <a
          href={plyUrl}
          download={`project_${projectId}.ply`}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#27272A] bg-[#111113] hover:bg-[#18181b] text-white"
        >
          <Download className="w-3 h-3" /> Download Original PLY
        </a>
      </header>

      {webgpuMissing && (
        <div className="px-4 py-2.5 bg-[#261f12] border-b border-[#f59e0b]/40 text-xs text-[#fbbf24] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              WebGPU is disabled on non-localhost HTTP origins (such as <code>192.168.x.x</code>). SuperSplat requires <code>localhost</code> or HTTPS for WebGPU.
            </span>
          </div>
          {localhostUrl && (
            <a
              href={localhostUrl}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#f59e0b] text-black font-semibold"
            >
              Open on localhost <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}

      {editorSrc ? (
        <iframe src={editorSrc} title="SplatSpace Editor" className="flex-1 w-full h-full border-0" />
      ) : (
        <div className="flex-1 flex items-center justify-center text-xs text-[#A1A1AA]">
          Loading SplatSpace Editor...
        </div>
      )}
    </div>
  );
}
