"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Assistants, type AssistantList } from "@/components/connect/assistants";
import { SettingsTitle } from "@/components/settings/settings-ui";
import { Notice } from "@/components/ui";
import { ApiError, ws } from "@/lib/api";
import { useApp } from "@/lib/store";

export default function AssistantSettings() {
  const { workspace } = useApp();
  const queries = useQueryClient();
  const key = ["connections", workspace.id];
  const { data, isError } = useQuery({ queryKey: key, queryFn: () => ws<AssistantList>("/connections"), refetchOnWindowFocus: true });
  const [error, setError] = useState<string | null>(null);
  const disconnect = async (id: string) => {
    setError(null);
    try {
      queries.setQueryData(key, await ws<AssistantList>(`/connections/${id}`, { method: "DELETE" }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work. Try again.");
    }
  };
  return (
    <div className="space-y-5">
      <SettingsTitle />
      {(error || isError) && <Notice tone="danger" role="alert">{error ?? "Couldn't load this. Try again."}</Notice>}
      <Assistants data={data ?? null} showWho={workspace.role !== "member"} onDisconnect={(id) => void disconnect(id)} />
    </div>
  );
}
