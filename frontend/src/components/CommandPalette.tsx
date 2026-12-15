"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Cpu, FolderKanban, ListTodo, Plus, Search, X } from "lucide-react";

interface ProjectItem {
  id: string;
  name: string;
  status: string;
}

export function CommandPalette({
  open,
  onClose,
  projects,
}: {
  open: boolean;
  onClose: () => void;
  projects: ProjectItem[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  if (!open) return null;

  const q = query.toLowerCase().trim();
  const navItems = [
    { label: "Go to Workspace (All Projects)", href: "/", icon: FolderKanban },
    { label: "Go to Processing Queue", href: "/queue", icon: ListTodo },
    { label: "Go to System & WSL2 Settings", href: "/settings", icon: Cpu },
    { label: "Create New Project", href: "/?create=1", icon: Plus },
  ].filter((n) => !q || n.label.toLowerCase().includes(q));

  const matchedProjects = projects.filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
  );

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center pt-20 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg bg-[#111113] border border-[#27272A] rounded-md shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 py-2.5 border-b border-[#27272A] flex items-center gap-2">
          <Search className="w-4 h-4 text-[#71717a]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to project, queue, or action..."
            className="flex-1 bg-transparent text-[#FAFAFA] placeholder:text-[#71717a] focus:outline-none"
          />
          <button onClick={onClose} className="text-[#71717a] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-3">
          {matchedProjects.length > 0 && (
            <div>
              <div className="px-2 py-1 text-[10px] font-mono uppercase text-[#71717a]">Projects</div>
              {matchedProjects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => go(`/projects/${p.id}`)}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded hover:bg-[#18181b] text-left"
                >
                  <span className="text-[#FAFAFA] font-medium">{p.name}</span>
                  <span className="text-[10px] font-mono text-[#71717a]">{p.status}</span>
                </button>
              ))}
            </div>
          )}

          {navItems.length > 0 && (
            <div>
              <div className="px-2 py-1 text-[10px] font-mono uppercase text-[#71717a]">Navigation &amp; Actions</div>
              {navItems.map((n) => {
                const Icon = n.icon;
                return (
                  <button
                    key={n.href}
                    onClick={() => go(n.href)}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded hover:bg-[#18181b] text-[#A1A1AA] hover:text-[#FAFAFA] text-left"
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{n.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
