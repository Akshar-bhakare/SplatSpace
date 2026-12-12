"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, CheckCircle2, Sparkles, X } from "lucide-react";
import { WS_BASE, apiFetch } from "../lib/api";

export interface AppNotification {
  id: string;
  project_id: string;
  type: string;
  title: string;
  message: string;
  action_label: string;
  action_url: string;
  is_read: boolean;
  created_at?: string;
}

export function NotificationCenter() {
  const router = useRouter();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<AppNotification | null>(null);
  const seenIds = useRef<Set<string>>(new Set());

  const loadNotifications = () => {
    apiFetch<AppNotification[]>("/api/notifications")
      .then((list) => {
        setItems(list);
        list.forEach((n) => seenIds.current.add(n.id));
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadNotifications();
    const ws = new WebSocket(`${WS_BASE}/ws/jobs`);
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.event === "notification" && msg.id && !seenIds.current.has(msg.id)) {
          seenIds.current.add(msg.id);
          const notif: AppNotification = {
            id: msg.id,
            project_id: msg.project_id,
            type: msg.type,
            title: msg.title,
            message: msg.message,
            action_label: msg.action_label,
            action_url: msg.action_url,
            is_read: false,
          };
          setItems((prev) => [notif, ...prev]);
          setToast(notif);
        }
      } catch {}
    };
    return () => ws.close();
  }, []);

  const unreadCount = items.filter((n) => !n.is_read).length;

  const handleAction = async (n: AppNotification) => {
    try {
      await apiFetch(`/api/notifications/${n.id}/read`, { method: "POST" });
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
    } catch {}
    setOpen(false);
    setToast(null);
    if (n.action_url) router.push(n.action_url);
  };

  const markAllRead = async () => {
    await apiFetch("/api/notifications/read-all", { method: "POST" }).catch(() => {});
    setItems((prev) => prev.map((x) => ({ ...x, is_read: true })));
  };

  return (
    <>
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="relative p-1.5 rounded hover:bg-[#232730] text-[#9ca3af] hover:text-white transition-colors"
          title="Notifications"
        >
          <Bell className="w-4 h-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#2563eb] text-[10px] font-semibold text-white flex items-center justify-center">
              {unreadCount}
            </span>
          )}
        </button>

        {open && (
          <div className="absolute right-0 mt-2 w-80 bg-[#161920] border border-[#2a303c] rounded shadow-xl z-50 overflow-hidden">
            <div className="px-3 py-2 border-b border-[#232730] flex items-center justify-between text-xs">
              <span className="font-semibold text-white">Notifications</span>
              {unreadCount > 0 && (
                <button onClick={markAllRead} className="text-[11px] text-[#60a5fa] hover:underline">
                  Mark all read
                </button>
              )}
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-[#232730]">
              {items.length === 0 ? (
                <div className="p-4 text-xs text-[#6b7280] text-center">No notifications yet.</div>
              ) : (
                items.map((n) => (
                  <div key={n.id} className={`p-3 text-xs space-y-1.5 ${n.is_read ? "opacity-65" : "bg-[#1a1f29]"}`}>
                    <div className="font-medium text-white">{n.title}</div>
                    <div className="text-[#9ca3af] text-[11px]">{n.message}</div>
                    {n.action_label && n.action_url && (
                      <button
                        onClick={() => handleAction(n)}
                        className="mt-1 px-2.5 py-1 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-[11px] font-medium"
                      >
                        {n.action_label}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 w-80 bg-[#181c24] border border-[#3b82f6]/50 rounded shadow-2xl p-4 text-xs space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-white">
              {toast.type === "training_completed" ? (
                <Sparkles className="w-4 h-4 text-[#10b981] shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-[#3b82f6] shrink-0" />
              )}
              <span>{toast.title}</span>
            </div>
            <button onClick={() => setToast(null)} className="text-[#9ca3af] hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[#9ca3af] text-[11px] leading-relaxed">{toast.message}</p>
          {toast.action_label && toast.action_url && (
            <div className="pt-1 flex justify-end">
              <button
                onClick={() => handleAction(toast)}
                className="px-3 py-1.5 rounded bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-medium"
              >
                {toast.action_label}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
