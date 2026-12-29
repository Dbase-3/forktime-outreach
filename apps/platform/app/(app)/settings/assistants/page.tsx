"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Assistants, type AssistantList } from "@/components/connect/assistants";
import { SettingsTitle } from "@/components/settings/settings-ui";
import { Notice } from "@/components/ui";
import { ApiError, ws } from "@/lib/api";
import type { Permission } from "@/lib/connect";
import { useApp } from "@/lib/store";

export default function AssistantSettings() {
  const { workspace } = useApp();
  const queries = useQueryClient();
  const key = ["connections", workspace.id];
  const { data, isError } = useQuery({ queryKey: key, queryFn: () => ws<AssistantList>("/connections"), refetchOnWindowFocus: true });
  const [error, setError] = useState<string | null>(null);
  const change = async (id: string, how: Parameters<typeof ws>[1]) => {
    setError(null);
    try {
      queries.setQueryData(key, await ws<AssistantList>(`/connections/${id}`, how));
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      return false;
    }
  };
  const setCan = (id: string, can: Permission[]) => {
    // Shown at once: a second switch pressed before the answer builds on the first.
    queries.setQueryData<AssistantList>(key, (now) => now && { ...now, connections: now.connections.map((c) => (c.id === id ? { ...c, can } : c)) });
    void change(id, { method: "PATCH", body: { can } }).then((ok) => (ok ? undefined : queries.invalidateQueries({ queryKey: key })));
  };
  return (
    <div className="space-y-5">
      <SettingsTitle />
      {(error || isError) && <Notice tone="danger" role="alert">{error ?? "Couldn't load this. Try again."}</Notice>}
      <Assistants data={data ?? null} showWho={workspace.role !== "member"} onDisconnect={(id) => void change(id, { method: "DELETE" })} onCan={setCan} />
    </div>
  );
}
