"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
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
  const [page, setPage] = useState(1);
  // The page being turned to shows when it's here; until then the one on screen stays.
  const { data, isError } = useQuery({ queryKey: [...key, page], queryFn: async () => ({ ...(await ws<AssistantList>(`/connections?page=${page}`)), page }), refetchOnWindowFocus: true, placeholderData: keepPreviousData });
  // What's connected is the same on every page.
  const showConnections = (next: (now: AssistantList["connections"]) => AssistantList["connections"]) =>
    queries.setQueriesData<AssistantList>({ queryKey: key }, (now) => now && { ...now, connections: next(now.connections) });
  const [error, setError] = useState<string | null>(null);
  const change = async (id: string, how: Parameters<typeof ws>[1]) => {
    setError(null);
    try {
      const { connections } = await ws<AssistantList>(`/connections/${id}`, how);
      showConnections(() => connections);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      return false;
    }
  };
  const setCan = (id: string, can: Permission[]) => {
    // Shown at once: a second switch pressed before the answer builds on the first.
    showConnections((now) => now.map((c) => (c.id === id ? { ...c, can } : c)));
    void change(id, { method: "PATCH", body: { can } }).then((ok) => (ok ? undefined : queries.invalidateQueries({ queryKey: key })));
  };
  return (
    <div className="space-y-5">
      <SettingsTitle />
      {(error || isError) && <Notice tone="danger" role="alert">{error ?? "Couldn't load this. Try again."}</Notice>}
      <Assistants data={data ?? null} showWho={workspace.role !== "member"} page={data?.page ?? 1} onPage={setPage} onDisconnect={(id) => void change(id, { method: "DELETE" })} onCan={setCan} />
    </div>
  );
}
