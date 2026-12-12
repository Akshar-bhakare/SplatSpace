"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";

interface TerminalConsoleProps {
  title: string;
  command?: string;
  logs: string;
  progress?: number;
  progressLabel?: string;
}

export function TerminalConsole({
  title,
  command,
  logs,
  progress,
  progressLabel,
}: TerminalConsoleProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [rawText, setRawText] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(logs || "").catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const lines = (logs || "").split("\n").filter((l) => l.length > 0);

  const colorize = (line: string) => {
    if (line.startsWith("$ ")) return "text-[#60a5fa]";
    if (line.includes("ERROR") || line.includes("failed") || line.includes("AssertionError") || line.includes("Traceback")) {
      return "text-[#f87171]";
    }
    if (line.includes("[FastGS]") || line.includes("Iter ") || line.includes("it/s")) {
      return "text-[#38bdf8]";
    }
    if (line.includes("SUCCESS") || line.includes("COMPLETED") || line.includes("Elapsed time")) {
      return "text-[#34d399]";
    }
    if (line.includes("WARNING")) return "text-[#fbbf24]";
    return "text-[#d4d4d8]";
  };

  const pct = Math.max(0, Math.min(100, Math.round((progress || 0) * 100)));

  return (
    <div className="rounded-md border border-[#27272A] bg-[#050505] overflow-hidden font-mono text-[11px]">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-[#27272A] bg-[#0c0c0e] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
          <span className="text-[#fafafa] font-sans text-xs font-medium truncate">{title}</span>
          {command && (
            <span className="px-2 py-0.5 rounded bg-[#18181b] border border-[#27272A] text-[#a1a1aa] text-[10px]">
              {command}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[10px] font-sans">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 px-2 py-1 rounded border border-[#27272A] bg-[#111113] text-[#a1a1aa] hover:text-[#fafafa]"
          >
            {copied ? <Check className="w-3 h-3 text-[#34d399]" /> : <Copy className="w-3 h-3" />}
            {copied ? "Copied" : "Copy Logs"}
          </button>
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className={`px-2 py-1 rounded border ${
              autoScroll ? "border-[#3b82f6]/50 bg-[#172133] text-[#93c5fd]" : "border-[#27272A] bg-[#111113] text-[#a1a1aa]"
            }`}
          >
            Auto-scroll: {autoScroll ? "ON" : "OFF"}
          </button>
          <button
            type="button"
            onClick={() => setRawText((v) => !v)}
            className={`px-2 py-1 rounded border ${
              rawText ? "border-[#3b82f6]/50 bg-[#172133] text-[#93c5fd]" : "border-[#27272A] bg-[#111113] text-[#a1a1aa]"
            }`}
          >
            Raw Text
          </button>
          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            className={`px-2 py-1 rounded border ${
              wrap ? "border-[#3b82f6]/50 bg-[#172133] text-[#93c5fd]" : "border-[#27272A] bg-[#111113] text-[#a1a1aa]"
            }`}
          >
            Wrap: {wrap ? "ON" : "OFF"}
          </button>
        </div>
      </div>

      {/* Log body */}
      <div
        ref={scrollRef}
        className={`p-3 h-64 overflow-y-auto overflow-x-auto leading-relaxed ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}
      >
        {lines.length === 0 ? (
          <div className="text-[#52525b]">Waiting for WSL2 output...</div>
        ) : rawText ? (
          <div className="text-[#d4d4d8]">{logs}</div>
        ) : (
          lines.map((line, i) => (
            <div key={i} className={colorize(line)}>
              {line}
            </div>
          ))
        )}
      </div>

      {/* Inline progress bar */}
      {progress !== undefined && (
        <div className="px-3 py-2 border-t border-[#27272A] bg-[#09090b] flex items-center gap-3">
          <div className="flex-1 h-1.5 bg-[#18181b] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#3b82f6] transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-[10px] text-[#a1a1aa] shrink-0">
            {pct}%{progressLabel ? ` • ${progressLabel}` : ""}
          </span>
        </div>
      )}
    </div>
  );
}
