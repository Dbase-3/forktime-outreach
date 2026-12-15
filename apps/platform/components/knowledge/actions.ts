"use client";

// Adding and changing knowledge documents, through the API. Web documents and
// files (PDF, Word .docx, text) are read on the server by a job; the list
// shows them as "reading" until they're done.

import { MAX_FILE_BYTES } from "@outreach/core/knowledge";
import type { KnowledgeDoc } from "@outreach/core/types";
import { addKnowledge, deleteKnowledge, refreshKnowledge, uploadKnowledge } from "@/lib/actions";
import { update } from "@/lib/store";

export type UrlMode = "page" | "sitemap" | "site";

interface AddOptions {
  availableToAll: boolean;
  attachTo?: string; // an agent id to attach the new document to
}

const KIND: Record<UrlMode, KnowledgeDoc["kind"]> = { page: "url", sitemap: "sitemap", site: "site" };

export async function addUrl(url: string, mode: UrlMode, opts: AddOptions & { autoRefresh: boolean }): Promise<string> {
  const doc = await addKnowledge({ kind: KIND[mode], source: url, availableToAll: opts.availableToAll, attachTo: opts.attachTo });
  return doc.id;
}

export async function refreshUrl(id: string): Promise<void> {
  await refreshKnowledge(id);
}

const UPLOADABLE = /\.(pdf|docx|txt|md|markdown|csv|json|html?|xml)$/i;

/** What the form hears while files go up, so it can count them and drop each one from its list as it lands. */
export interface UploadProgress {
  /** Before each file: it is number `n` of `of`. */
  uploading?: (n: number, of: number) => void;
  /** After a file is on the server. A retry then sends only the ones that weren't. */
  added?: (file: File) => void;
}

/** Each file is sent to the server, which reads it. Returns a line per file that couldn't be added: its name and why. */
export async function addFiles(files: File[], opts: AddOptions, progress: UploadProgress = {}): Promise<string[]> {
  const problems: string[] = [];
  for (const [i, file] of files.entries()) {
    progress.uploading?.(i + 1, files.length);
    if (file.size > MAX_FILE_BYTES) {
      problems.push(`${file.name}: files can be up to 15 MB.`);
      continue;
    }
    if (/\.doc$/i.test(file.name)) {
      problems.push(`${file.name}: old Word files can't be read. Save it as .docx or PDF.`);
      continue;
    }
    if (!UPLOADABLE.test(file.name)) {
      problems.push(`${file.name}: use PDF, Word (.docx) or a text file.`);
      continue;
    }
    try {
      await uploadKnowledge(file, opts);
      progress.added?.(file);
    } catch (err) {
      problems.push(`${file.name}: ${err instanceof Error ? err.message : "couldn't be added."}`);
    }
  }
  return problems;
}

export async function addText(name: string, content: string, opts: AddOptions): Promise<string> {
  const doc = await addKnowledge({ kind: "text", name: name.trim() || "Untitled text", content, availableToAll: opts.availableToAll, attachTo: opts.attachTo });
  return doc.id;
}

/** Name, "available to all" and "keep up to date" save in the background (lib/store). */
export function setDoc(id: string, changes: Pick<Partial<KnowledgeDoc>, "name" | "availableToAll" | "autoRefresh">): void {
  update((s) => ({ ...s, knowledge: s.knowledge.map((d) => (d.id === id ? { ...d, ...changes } : d)) }));
}

export async function removeDoc(id: string): Promise<void> {
  await deleteKnowledge(id);
}

/** Attaching is part of the agent's draft, so it saves with the agent. */
export function toggleAttached(docId: string, flowId: string, on: boolean): void {
  update((s) => ({
    ...s,
    flows: s.flows.map((f) => (f.id !== flowId ? f : { ...f, knowledgeIds: on ? [...new Set([...f.knowledgeIds, docId])] : f.knowledgeIds.filter((k) => k !== docId) })),
  }));
}

export function urlMode(doc: KnowledgeDoc): UrlMode {
  return doc.kind === "sitemap" ? "sitemap" : doc.kind === "site" ? "site" : "page";
}
