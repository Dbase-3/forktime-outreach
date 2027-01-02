"use client";

// Help (review 2026-12-16: there was nowhere to turn). One panel, opened from the sidebar and the phones' More
// sheet: how Minti works in six steps, the handful of words the app uses, and how to reach us. No docs site yet, so
// everything a new person needs is here.

import { ArrowRight, Mail } from "lucide-react";
import Link from "next/link";
import { HELP_EMAIL, helpMailto } from "@/lib/help";
import { HOW_IT_WORKS } from "@/lib/setup-steps";
import { useApp } from "@/lib/store";
import { Sheet } from "./ui";

/** The words the app uses that a new person won't know yet, each in one line. */
const WORDS: { word: string; means: string }[] = [
  { word: "Agent", means: "The voice on the phone: what it says, what it knows and the steps it follows." },
  { word: "Overview", means: "The agent's first tab: its phone number, whether it's live and which version calls use, its campaigns and its last calls." },
  { word: "Workflow", means: "The agent's steps, in order: what it says, what it asks, and how the call ends." },
  { word: "Preview", means: "Talk to an agent from your browser before any real call." },
  { word: "Said as", means: "A line you wrote, put the way it sounds best said out loud, with every fact kept. Calls say that version; yours stays as you typed it." },
  { word: "Rehearsal", means: "Minti rings the agent with practice callers and improves what goes wrong." },
  { word: "Go live", means: "Give the agent a phone number so it takes real calls. A draft agent never does." },
  { word: "Who answers", means: "Agents can share a phone number and all call from it. One of them answers when someone rings it, or nobody: you pick on Numbers." },
  { word: "Publish changes", means: "Calls use the agent as it was when it last went live. Publishing puts your newer edits on calls." },
  { word: "History", means: "Every version you've published, what changed and how its calls went. Restore puts an earlier one back into your draft." },
  { word: "Campaign", means: "One agent calling one list of people, in the days and hours you choose." },
  { word: "Knowledge", means: "Your website, files and notes. Agents answer questions from them." },
];

export function HelpSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { workspace } = useApp();
  return (
    <Sheet open={open} onClose={onClose} title="Help">
      <div className="space-y-8">
        <section>
          <h3 className="eyebrow mb-3">How Minti works</h3>
          <ol className="space-y-1">
            {HOW_IT_WORKS.map((step, i) => (
              <li key={step.title}>
                <Link href={step.href} onClick={onClose} className="group flex items-start gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-subtle">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface font-mono text-xs text-fg-2">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-fg">{step.title}</span>
                    <span className="mt-0.5 block text-sm leading-relaxed text-fg-3">{step.detail}</span>
                  </span>
                  <ArrowRight size={14} className="mt-1 shrink-0 text-fg-4 transition-colors group-hover:text-fg" aria-hidden />
                </Link>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <h3 className="eyebrow mb-3">Words you&apos;ll see</h3>
          <dl className="divide-y divide-line rounded-xl border border-line">
            {WORDS.map(({ word, means }) => (
              <div key={word} className="px-3.5 py-2.5">
                <dt className="text-sm font-medium text-fg">{word}</dt>
                <dd className="mt-0.5 text-sm leading-relaxed text-fg-3">{means}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section>
          <h3 className="eyebrow mb-3">Still stuck?</h3>
          <div className="rounded-xl border border-line bg-subtle/60 p-4">
            <p className="text-sm text-fg-2">Write to us and a person answers. Tell us what you were trying to do.</p>
            <a href={helpMailto(workspace.id)} className="btn-secondary mt-3">
              <Mail size={14} aria-hidden /> Email {HELP_EMAIL}
            </a>
          </div>
        </section>
      </div>
    </Sheet>
  );
}
