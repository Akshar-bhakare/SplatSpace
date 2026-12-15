"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Box } from "lucide-react";
import { apiFetch } from "../../lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{ initialized: boolean }>("/api/auth/status")
      .then((d) => {
        setInitialized(d.initialized);
        if (!d.initialized) setMode("register");
      })
      .catch(() => setInitialized(true));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      await apiFetch(endpoint, {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      router.push("/");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#111317] text-[#e5e7eb] flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-[#161920] border border-[#262b36] rounded-md p-6">
        <div className="flex items-center gap-2 mb-5">
          <Box className="w-5 h-5 text-[#3b82f6]" />
          <h1 className="text-base font-semibold text-white">SplatSpace</h1>
        </div>
        <p className="text-xs text-[#9ca3af] mb-5">
          {mode === "register"
            ? "Create your local workstation account."
            : "Sign in to your local SplatSpace workspace."}
        </p>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-xs text-[#9ca3af] mb-1">Username</label>
            <input
              type="text"
              required
              minLength={3}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#111317] border border-[#2a303c] rounded text-white focus:outline-none focus:border-[#3b82f6]"
            />
          </div>
          <div>
            <label className="block text-xs text-[#9ca3af] mb-1">Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#111317] border border-[#2a303c] rounded text-white focus:outline-none focus:border-[#3b82f6]"
            />
          </div>
          {error && <div className="text-xs text-[#f87171]">{error}</div>}
          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 text-xs font-medium bg-[#2563eb] hover:bg-[#1d4ed8] text-white rounded transition-colors disabled:opacity-50"
          >
            {loading ? "Please wait..." : mode === "register" ? "Create Account" : "Sign In"}
          </button>
        </form>
        {initialized && (
          <button
            type="button"
            onClick={() => setMode(mode === "login" ? "register" : "login")}
            className="mt-4 text-xs text-[#9ca3af] hover:text-white"
          >
            {mode === "login" ? "Need an account? Register" : "Already have an account? Sign in"}
          </button>
        )}
      </div>
    </div>
  );
}
