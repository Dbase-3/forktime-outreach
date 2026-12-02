"use client";

// Calls /api/agents/generate: write a whole agent from a description, or
// rebuild just its workflow from its instructions.

import { useRef, useState } from "react";
import { currentWorkspace } from "@/lib/api";
import { openUpgrade } from "@/lib/upgrade";
import type { DraftParts, DraftRequest } from "@outreach/core/agent-draft";
import type { AppState, Step } from "@outreach/core/types";

export function draftFields(app: AppState): DraftRequest["fields"] {
  return app.fieldDefs.map((d) => ({ key: d.key, label: d.label, type: d.type }));
}

export function useAgentWriter() {
  const [busy, setBusy] = useState<null | "agent" | "workflow">(null);
  const [mode, setMode] = useState<"agent" | "workflow" | null>(null); // what the last call was
  const [error, setError] = useState<string | null>(null);
  const last = useRef<string | null>(null); // the latest error, readable straight after an await

  async function call<T>(req: DraftRequest): Promise<T | null> {
    setBusy(req.mode);
    setMode(req.mode);
    setError(null);
    last.current = null;
    try {
      // The route checks the session and this workspace's subscription with the API (lib/server/payer.ts).
      const res = await fetch("/api/agents/generate", { method: "POST", headers: { "content-type": "application/json", "x-workspace": currentWorkspace() ?? "" }, body: JSON.stringify(req) });
      const body = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) {
        // The free plan's AI builds are used up: the upgrade sheet says so (owner 2026-12-03).
        if (res.status === 402) openUpgrade({ title: "Keep building with AI", reason: body.error, what: "keep building agents with AI" });
        last.current = body.error ?? "Something went wrong. Try again.";
        setError(last.current);
        return null;
      }
      return body;
    } catch {
      last.current = "Couldn't reach the server. Check your connection and try again.";
      setError(last.current);
      return null;
    } finally {
      setBusy(null);
    }
  }

  return {
    busy,
    mode,
    error,
    lastError: () => last.current,
    clearError: () => setError(null),
    writeAgent: async (req: Omit<DraftRequest, "mode">) => (await call<{ draft: DraftParts }>({ ...req, mode: "agent" }))?.draft ?? null,
    rebuildWorkflow: async (req: Omit<DraftRequest, "mode">) => (await call<{ steps: Step[] }>({ ...req, mode: "workflow" }))?.steps ?? null,
  };
}
