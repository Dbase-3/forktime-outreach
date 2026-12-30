"use client";

// Texts and emails to callers (owner 2026-12-11, AppSumo build step 5): what this agent can send the person on the
// call, each with when to send it and what it says ({variables} are filled from the call). The agent decides when a
// call matches; a Text step in the workflow can send one too. Texts go only to the number the call is on, from the
// agent's own number; emails to the address the caller confirms, from the business, replies to the business.

import clsx from "clsx";
import { Mail, MessageSquare, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { TEXT_MAX_CHARS, textParts } from "@outreach/core/caller-messages";
import { allSteps, newId } from "@outreach/core/flow-tree";
import { humanize } from "@outreach/core/format";
import { variableGroups } from "@outreach/core/variables";
import type { AppState, CallerMessage, Flow } from "@outreach/core/types";
import { callerMessagesReady } from "@/lib/actions";
import { withFacts } from "../flow/step-sheet";
import { Field, Notice, Sheet } from "../ui";
import { VarText } from "../var-text";

type Ready = Awaited<ReturnType<typeof callerMessagesReady>>;
let readyOnce: Promise<Ready> | null = null;

/** What this server can send (asked once per page load); null until it answers. */
export function useMessagesReady(): Ready | null {
  const [ready, setReady] = useState<Ready | null>(null);
  useEffect(() => {
    let live = true;
    readyOnce ??= callerMessagesReady().catch(() => ((readyOnce = null), { texts: false, textsAustralia: false, emails: false }));
    void readyOnce.then((r) => live && setReady(r));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

export function CallerMessagesSection({ flow, app, onEdit, bare }: { flow: Flow; app: AppState; onEdit: (fn: (f: Flow) => Flow) => void; /** Inside a card that has the title. */ bare?: boolean }) {
  const [editing, setEditing] = useState<CallerMessage | "text" | "email" | null>(null);
  const ready = useMessagesReady();
  const list = flow.messages ?? [];
  const usedBy = (id: string) => JSON.stringify(flow.steps).includes(`"messageId":"${id}"`);
  // Texts to Australian mobiles go from Minti's own sender; anywhere else from the agent's own number (not the shared demo line).
  const own = app.numbers.find((n) => n.id === flow.numberId && !n.shared && n.real);
  const save = (m: CallerMessage) => {
    onEdit((f) => {
      const all = f.messages ?? [];
      return { ...f, messages: all.some((x) => x.id === m.id) ? all.map((x) => (x.id === m.id ? m : x)) : [...all, m] };
    });
    setEditing(null);
  };
  const remove = (m: CallerMessage) => {
    if (usedBy(m.id) && !window.confirm(`A Text step sends "${m.name}". Remove it anyway? That step will need another message.`)) return;
    onEdit((f) => ({ ...f, messages: (f.messages ?? []).filter((x) => x.id !== m.id) }));
  };
  const hasTexts = list.some((m) => m.channel === "text");

  return (
    <section>
      {!bare && <h3 className="eyebrow mb-1">Texts and emails</h3>}
      <p className="mb-3 text-sm text-fg-3">What the agent can send the person it&apos;s talking to: directions, a price list, a link. It sends one when the call matches, or when they ask.</p>
      {hasTexts && ready && !ready.texts && !ready.textsAustralia && <Note>Texts aren&apos;t switched on for your account yet, so the agent will say it can&apos;t text. Emails work.</Note>}
      {hasTexts && ready && !ready.texts && ready.textsAustralia && <Note>For now the agent can text Australian mobiles only. Callers on other numbers are told it can&apos;t text. Emails work everywhere.</Note>}
      {hasTexts && ready?.texts && !ready.textsAustralia && <Note>Texts to Australian mobiles aren&apos;t switched on yet. Other countries work.</Note>}
      {hasTexts && ready?.texts && !own && <Note>{ready.textsAustralia ? "Australian mobiles get texts now. To text other numbers, give the agent a phone number of its own (Overview → Phone number)." : "Texts go from the agent\u2019s own phone number. Give it one of yours (Overview → Phone number) so it can text."}</Note>}
      {list.length > 0 && (
        <ul className="mb-2 divide-y divide-line rounded-xl border border-line">
          {list.map((m) => {
            const Icon = m.channel === "email" ? Mail : MessageSquare;
            return (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-2">
                  <Icon size={15} />
                </span>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(m)}>
                  <span className="block truncate text-sm font-medium">{m.name || "Unnamed"}</span>
                  <span className="block truncate text-xs text-fg-3">
                    {m.channel === "email" ? "Email" : "Text"} · {m.afterBooking ? "After every booking" : m.when || "No “when” yet"}
                  </span>
                </button>
                <button type="button" className="btn-icon h-7 w-7 hover:text-rose-600" aria-label={`Remove ${m.name}`} onClick={() => remove(m)}>
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary h-9" onClick={() => setEditing("text")}>
          <Plus size={15} /> Add a text
        </button>
        <button type="button" className="btn-secondary h-9" onClick={() => setEditing("email")}>
          <Plus size={15} /> Add an email
        </button>
      </div>
      <MessageSheet key={typeof editing === "string" ? editing : (editing?.id ?? "closed")} message={editing} flow={flow} app={app} onClose={() => setEditing(null)} onSave={save} />
    </section>
  );
}

/** Keyed by what's being edited (the parent), so the form starts from it each time it opens. */
function MessageSheet({ message, flow, app, onClose, onSave }: { message: CallerMessage | "text" | "email" | null; flow: Flow; app: AppState; onClose: () => void; onSave: (m: CallerMessage) => void }) {
  const start = message && typeof message === "object" ? message : null;
  const channel: CallerMessage["channel"] = start?.channel ?? (message === "email" ? "email" : "text");
  const [name, setName] = useState(start?.name ?? "");
  const [when, setWhen] = useState(start?.when ?? "");
  const [subject, setSubject] = useState(start?.subject ?? "");
  const [body, setBody] = useState(start?.body ?? "");
  const [replyTo, setReplyTo] = useState(start?.replyTo ?? "");
  const [afterBooking, setAfterBooking] = useState(Boolean(start?.afterBooking));
  const [anyNumber, setAnyNumber] = useState(Boolean(start?.anyNumber));
  const books = allSteps(flow.steps).some((s) => s.kind === "action" && s.action === "book");
  // What a message can use: the contact's fields, the workflow's answers (booked_time included), the business facts.
  const groups = useMemo(() => {
    const answers = allSteps(flow.steps).flatMap((s) => (s.kind === "ask" && s.field ? [{ key: s.field, label: humanize(s.field) }] : []));
    const booked = books ? [{ key: "booked_time", label: "Booked time" }] : [];
    return withFacts(variableGroups(app.fieldDefs, [...answers, ...booked]), flow.facts);
  }, [flow.steps, flow.facts, app.fieldDefs, books]);
  const email = channel === "email";
  const tooLong = !email && body.length > TEXT_MAX_CHARS;
  const replyBad = replyTo.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(replyTo.trim());
  const ok = name.trim() && (afterBooking || when.trim()) && body.trim() && (!email || subject.trim()) && !tooLong && !replyBad;
  const parts = textParts(body);

  return (
    <Sheet
      open={message !== null}
      onClose={onClose}
      title={start ? `Edit ${start.name || (email ? "email" : "text")}` : email ? "An email the agent sends" : "A text the agent sends"}
      footer={
        <button
          type="button"
          className="btn-primary w-full"
          disabled={!ok}
          onClick={() =>
            onSave({
              id: start?.id ?? newId("msg"),
              name: name.trim(),
              channel,
              when: when.trim(),
              ...(afterBooking ? { afterBooking: true } : {}),
              ...(!email && !afterBooking && anyNumber ? { anyNumber: true } : {}),
              ...(email ? { subject: subject.trim(), ...(replyTo.trim() ? { replyTo: replyTo.trim() } : {}) } : {}),
              body: body.trim(),
            })
          }
        >
          {start ? "Save" : "Add"}
        </button>
      }
    >
      <div className="space-y-5">
        <Field label="Name" hint="How you and the agent know it: “I'll text you the directions.”">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={email ? "Price list" : "Directions"} autoFocus />
        </Field>
        {(books || afterBooking) && (
          <label className="flex items-start gap-3 rounded-lg bg-subtle p-3 text-sm">
            <input type="checkbox" className="mt-0.5 accent-[rgb(var(--fg))]" checked={afterBooking} onChange={(e) => setAfterBooking(e.target.checked)} />
            <span>
              <span className="block font-medium">Send after every booking</span>
              <span className="block text-fg-3">Goes by itself the moment a time is booked on the call, with the booked time. {email ? "Only when the agent already has their email address." : ""}</span>
            </span>
          </label>
        )}
        {!afterBooking && (
          <Field label="When should it go?" hint="The agent sends it when the call matches this, or when they ask for it.">
            <textarea className="field min-h-20" value={when} onChange={(e) => setWhen(e.target.value)} placeholder={email ? "They ask what it costs." : "They ask where we are or how to get here."} />
          </Field>
        )}
        {email && (
          <Field label="Subject">
            <input className="field" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Our prices" />
          </Field>
        )}
        <div>
          <span className="label">{email ? "What it says" : "The text"}</span>
          <VarText value={body} onChange={setBody} groups={groups} className={clsx("field", email ? "min-h-40" : "min-h-28")} placeholder={email ? "Hi {first_name|there},\n\nHere are our prices: …" : "Hi {first_name|there}, we're at 12 King St. Parking is behind the shop."} />
          {!email && (
            <span className={clsx("hint block", tooLong && "text-rose-700 dark:text-rose-400")}>
              {body.length} of {TEXT_MAX_CHARS} characters{parts > 1 ? ` · sent as ${parts} texts` : ""}{!afterBooking && anyNumber ? "" : ". Goes only to the number the call is on."}
            </span>
          )}
          {email && <span className="hint block">Goes only to an email you already have for them: the agent never asks for one on a call. It comes from your business name.</span>}
        </div>
        {!email && !afterBooking && (
          <label className="flex items-start gap-3 rounded-lg bg-subtle p-3 text-sm">
            <input type="checkbox" className="mt-0.5 accent-[rgb(var(--fg))]" checked={anyNumber} onChange={(e) => setAnyNumber(e.target.checked)} />
            <span>
              <span className="block font-medium">Can go to another number</span>
              <span className="block text-fg-3">If they&apos;d like it on a different phone, the agent takes that number, reads it back, and sends it there once they say it&apos;s right.</span>
            </span>
          </label>
        )}
        {email && (
          <Field label="Replies go to" hint="Blank: the workspace owner's email.">
            <input className="field" type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="hello@yourbusiness.com" aria-invalid={replyBad} />
          </Field>
        )}
      </div>
    </Sheet>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <Notice className="mb-3">{children}</Notice>;
}
