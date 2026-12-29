"use client";

// Choosing an agent's phone number. A number belongs to one agent: picking one
// that's taken shows who has it (owner 2026-11-26). "Decide later" never blocks
// anyone. Real numbers (owner 2026-12-02) are bought on Numbers and make and
// answer calls; the shared Minti line only makes them; old made-up sample
// numbers are listed apart, as samples that can't call.

import clsx from "clsx";
import { Check, Loader2, Phone, Search } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KIND_LABEL, allCountries, nextNumberIs, numberOwner, type NumberKind, type Offer } from "@outreach/core/numbers";
import { PLAN, money } from "@outreach/core/billing";
import type { NumberWanted } from "@outreach/core/app-links";
import { countryOfZone } from "@outreach/core/phone";
import { useApp } from "@/lib/store";
import { useBilling } from "../billing";
import { ApiError, ws } from "@/lib/api";
import { addNumber, searchNumbers } from "@/lib/actions";
import type { Flow, PhoneNumber } from "@outreach/core/types";
import { Notice, NOTICE_BUTTON, Segmented } from "../ui";
import { waitingKey } from "./number-requests";

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export function describeNumber(n: PhoneNumber): string {
  if (n.shared) return n.outboundOnly ? "Minti line · makes calls, doesn't take them" : "Minti line · makes and answers calls";
  if (n.sample) return "Sample number · can't call";
  return `${KIND_LABEL[n.kind]} · ${countryName(n.country)}${n.real ? " · makes and answers calls" : ""}`;
}

/**
 * The two kinds of number that aren't your own, each with a short name and one sentence saying what it can do
 * (review 2026-12-16: "Minti line" and "Sample number" were never explained). Null for an ordinary number.
 */
export function numberNote(n: PhoneNumber): { label: string; text: string } | null {
  if (n.shared) return { label: "Minti line", text: `A shared number for trying calls out. ${n.outboundOnly ? "It can ring people, but calls to it aren't answered." : "It can ring people, and a live agent here answers calls to it."}` };
  if (n.sample) return { label: "Sample number", text: "A placeholder from before real numbers. It can't make or take calls." };
  return null;
}

/** Your own numbers first, then the Minti line, samples last. */
const rank = (n: PhoneNumber) => (n.real ? 0 : n.shared ? 1 : n.sample ? 3 : 2);
export const byUse = (a: PhoneNumber, b: PhoneNumber) => rank(a) - rank(b);


export function NumberPicker({
  numbers,
  flows,
  value,
  onChange,
  exceptFlowId,
  onGetNumber,
}: {
  numbers: PhoneNumber[];
  flows: Pick<Flow, "id" | "name" | "numberId">[];
  value: string | undefined;
  onChange: (numberId: string | undefined) => void;
  exceptFlowId?: string;
  /** Unused while numbers can't be bought (kept so callers don't change). */
  onGetNumber?: () => void;
}) {
  // The parent holds the choice; a taken number can be chosen (to see who has it) but not saved.
  const blockedBy = numberOwner(flows, value, exceptFlowId);
  const hasLine = numbers.some((n) => n.shared); // only workspaces that don't pay have it (since 2026-12-02)
  const real = numbers.filter((n) => !n.sample).sort(byUse);
  const samples = numbers.filter((n) => n.sample);
  const free = real.filter((n) => !numberOwner(flows, n.id, exceptFlowId));
  const taken = real.filter((n) => numberOwner(flows, n.id, exceptFlowId));
  const current = numbers.find((n) => n.id === value);
  // "Numbers" was plain text: the page it names is one click away.
  const numbersLink = <Link href="/numbers" className="font-medium text-accent hover:underline">Numbers</Link>;

  return (
    <div className="space-y-2">
      <select
        className={clsx("field font-mono", blockedBy && "border-amber-500/60")}
        value={value ?? ""}
        aria-label="Phone number"
        onChange={(e) => {
          onChange(e.target.value || undefined);
        }}
      >
        <option value="">Decide later</option>
        {free.length > 0 && (
          <optgroup label="Not in use">
            {free.map((n) => <option key={n.id} value={n.id}>{n.display} · {describeNumber(n)}</option>)}
          </optgroup>
        )}
        {taken.length > 0 && (
          <optgroup label="Used by another agent">
            {taken.map((n) => <option key={n.id} value={n.id}>{n.display} · used by {numberOwner(flows, n.id, exceptFlowId)?.name}</option>)}
          </optgroup>
        )}
        {samples.length > 0 && (
          <optgroup label="Samples (can't call)">
            {samples.map((n) => <option key={n.id} value={n.id}>{n.display}{numberOwner(flows, n.id, exceptFlowId) ? ` · used by ${numberOwner(flows, n.id, exceptFlowId)?.name}` : ""}</option>)}
          </optgroup>
        )}
      </select>

      {blockedBy ? (
        <Notice role="alert" title={`This number belongs to ${blockedBy.name}.`} action={<Link href={`/agents/${blockedBy.id}`} className={NOTICE_BUTTON}>Open {blockedBy.name}</Link>}>
          One agent at a time uses a number. To use it here, first set {blockedBy.name}&apos;s number to Decide later on its Setup tab.
        </Notice>
      ) : (
        <p className="text-xs text-fg-3">
          {current?.real
            ? "It calls from this number, and answers calls to it."
            : current?.shared && !current.outboundOnly
              ? "It calls from the Minti line, and answers calls to it once it's live."
            : current?.shared
              ? <>It calls from the Minti line. Calls to the Minti line aren&apos;t answered: get your own number on {numbersLink} for that.</>
              : current?.sample
                ? `A sample number can't call. Pick your own number${hasLine ? " or the Minti line" : ""}.`
                : <>It needs a number before it goes live. Get your own on {numbersLink}{hasLine ? ", or use the Minti line to make calls" : ""}.</>}
        </p>
      )}
    </div>
  );
}

/**
 * Get a real number (owner 2026-12-02): any country the phone company sells in, by type and an optional
 * area code. The first one comes with the subscription; each one after that is 10 a month. Buying asks
 * once more, because it can't be undone for free. A workspace that doesn't pay (exempt, or a server that
 * doesn't charge: `billing.required` false) is never shown a price (review B13).
 */
export function GetNumber({ onAdded, forAgent, wanted }: { onAdded: (n: PhoneNumber) => void; forAgent?: { id: string; name: string }; /** From a link: filled in and searched already. */ wanted?: NumberWanted | null }) {
  const app = useApp();
  const queries = useQueryClient();
  const { data: billing } = useBilling();
  const countries = useMemo(() => allCountries(), []);
  const countryHint = useId();
  const [country, setCountry] = useState<string>(countries.find((c) => c.code === wanted?.country)?.code ?? countryOfZone(app.settings.timezone));
  const [kind, setKind] = useState<NumberKind>(wanted?.kind ?? "local");
  const [area, setArea] = useState(wanted?.area ?? "");
  const [asked, setAsked] = useState<{ country: string; kind: NumberKind; area: string } | null>(wanted?.country ? { country, kind, area: kind === "local" ? area : "" } : null);
  const offersQuery = useQuery({ queryKey: ["number-offers", asked], queryFn: () => searchNumbers(asked!.country, asked!.kind, asked!.area), enabled: asked !== null, staleTime: 60_000, retry: false });
  const offers = offersQuery.data ?? [];
  const needsDocs = offersQuery.error instanceof ApiError && offersQuery.error.code === "needs_documents";
  const [confirm, setConfirm] = useState<Offer | null>(null);
  const [buying, setBuying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The list answers one question (country, type, area code). When any of them changes it's put away, with any
  // open "Get it": numbers from the last search stayed on screen with live buttons under the new choice.
  const putAway = () => {
    setAsked(null);
    setConfirm(null);
    setProblem(null);
  };
  const extraPrice = billing ? `${money(PLAN.extraNumberMonthly, billing.currency)} a month` : "an extra charge";
  // Included or extra from the numbers you have NOW, not from when the list was loaded (a list saved from
  // before the first purchase still said "included", owner 2026-12-02). The server checks it again on buying.
  const nextIs = nextNumberIs(app.numbers.filter((n) => n.real).length);
  const free = billing?.required === false;
  const priceLine = free ? "No charge" : nextIs === "included" ? "Included with your plan, no extra charge" : extraPrice;
  const priceSentence = (display: string) =>
    free ? `${display} is yours at no charge.` : nextIs === "included" ? `${display} comes with your plan: no extra charge.` : `${display} adds ${extraPrice} to your subscription. The rest of this month is charged to your card now.`;

  const buy = async (o: Offer) => {
    setBuying(true);
    setProblem(null);
    try {
      const n = await addNumber(o);
      void queries.invalidateQueries({ queryKey: ["billing", app.workspace.id] });
      queries.removeQueries({ queryKey: ["number-offers"] }); // their prices changed
      onAdded(n);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't get that number.");
      void offersQuery.refetch();
    } finally {
      setBuying(false);
      setConfirm(null);
    }
  };

  return (
    <div className="space-y-4">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setProblem(null);
          setAsked({ country, kind, area: kind === "local" ? area : "" });
        }}
      >
        <div className="grid gap-x-3 sm:grid-cols-2">
          <label className="block">
            <span className="label">Country</span>
            <select
              className="field"
              value={country}
              aria-describedby={countryHint}
              onChange={(e) => {
                setCountry(e.target.value);
                putAway();
              }}
            >
              {countries.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}
            </select>
          </label>
          {/* Said before the search, not after it: which countries ask for documents used to show only once you'd searched one. On phones it sits right under Country; from sm up, under the row. */}
          <p id={countryHint} className="hint order-2 sm:order-3 sm:col-span-2">United States and Canada numbers are ready straight away. Many other countries ask for proof of address first; we set those up with you.</p>
          <label className={clsx("order-3 mt-3 block sm:order-2 sm:mt-0", kind !== "local" && "opacity-50")}>
            <span className="label">Area code (if you want one)</span>
            <input
              className="field font-mono"
              inputMode="numeric"
              value={area}
              disabled={kind !== "local"}
              onChange={(e) => {
                const next = e.target.value.replace(/\D/g, "").slice(0, 6);
                if (next === area) return;
                setArea(next);
                putAway();
              }}
              placeholder="e.g. 2, 415"
            />
          </label>
        </div>
        <div role="group" aria-label="Number type">
          <span className="label">Type</span>
          <Segmented<NumberKind>
            value={kind}
            onChange={(k) => {
              if (k === kind) return;
              setKind(k);
              putAway();
            }}
            options={(["local", "mobile", "tollfree"] as NumberKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          />
          <p className="mt-1.5 text-xs text-fg-3">{kind === "local" ? "Looks local to the people you call. Best for most businesses." : kind === "mobile" ? "A mobile number, where the country sells them." : "Free for callers to ring. Good for answering lines."}</p>
        </div>
        <button type="submit" className="btn-secondary" disabled={offersQuery.isFetching}>
          {offersQuery.isFetching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />} Find numbers
        </button>
      </form>

      {asked && (
        <div>
          <span className="label">Available now</span>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
            {offersQuery.isLoading && Array.from({ length: 3 }, (_, i) => <li key={i} className="px-3 py-3"><span className="skeleton block h-4 w-36 rounded" /></li>)}
            {!offersQuery.isLoading && !offers.length && !needsDocs && <li className="px-3 py-3 text-sm text-fg-3">{offersQuery.error ? (offersQuery.error as Error).message : "None for sale there right now. Try another area code or type."}</li>}
            {needsDocs && asked && <NeedsDocuments error={offersQuery.error as ApiError} asked={asked} forAgent={forAgent} />}
            {offers.map((o) => (
              <li key={o.e164} className="px-3 py-2.5">
                <div className="flex items-center gap-3">
                  <Phone size={14} className="shrink-0 text-fg-4" />
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm">{o.display}</div>
                    <div className="truncate text-xs text-fg-3">{[o.locality, priceLine].filter(Boolean).join(" · ")}</div>
                  </div>
                  <button type="button" className="btn-secondary h-8 px-3 text-sm" disabled={buying} onClick={() => setConfirm(o)}>
                    Get it
                  </button>
                </div>
                {confirm?.e164 === o.e164 && (
                  <div className="mt-2.5 rounded-lg border border-line bg-subtle/60 p-3 text-sm">
                    <p>{priceSentence(o.display)} It makes and answers calls for the agent you give it to.</p>
                    <div className="mt-2.5 flex gap-2">
                      <button type="button" className="btn-primary h-8 px-3 text-sm" disabled={buying} onClick={() => void buy(o)}>
                        {buying ? <><Loader2 size={14} className="animate-spin" /> Getting it…</> : <><Check size={14} /> Get {o.display}</>}
                      </button>
                      <button type="button" className="btn-ghost h-8 px-3 text-sm" disabled={buying} onClick={() => setConfirm(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {problem && <p className="mt-1.5 text-sm text-rose-700 dark:text-rose-400">{problem}</p>}
        </div>
      )}
    </div>
  );
}

/** The carrier needs documents for numbers here: say what, and ask the Minti team to set one up. */
function NeedsDocuments({ error, asked, forAgent }: { error: ApiError; asked: { country: string; kind: NumberKind; area: string }; forAgent?: { id: string; name: string } }) {
  const documents = ((error.details as { documents?: string[] } | undefined)?.documents ?? []).slice(0, 6);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const queries = useQueryClient();
  const app = useApp();
  const [problem, setProblem] = useState<string | null>(null);
  if (state === "sent")
    return (
      <li className="px-3 py-3 text-sm">
        {forAgent
          ? `Thanks. We'll get in touch by email to set it up. When it's ready it goes straight onto ${forAgent.name}, and we email you: then press Go live.`
          : "Thanks. We'll get in touch by email to set it up, then it shows here."}
      </li>
    );
  return (
    <li className="space-y-2.5 px-3 py-3 text-sm">
      <p>{error.message}</p>
      {documents.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-fg-2">
          {documents.map((d) => <li key={d}>{d}</li>)}
        </ul>
      )}
      <textarea className="field min-h-16 text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything we should know (the area you want, your business address)" aria-label="Note for the Minti team" />
      <button
        type="button"
        className="btn-primary h-8 px-3 text-sm"
        disabled={state === "sending"}
        onClick={async () => {
          setState("sending");
          setProblem(null);
          try {
            await ws("/numbers/requests", { body: { ...asked, note, agentId: forAgent?.id ?? null } });
            setState("sent");
            void queries.invalidateQueries({ queryKey: waitingKey(app.workspace.id) });
          } catch (err) {
            setProblem(err instanceof Error ? err.message : "That didn't send. Try again.");
            setState("idle");
          }
        }}
      >
        {state === "sending" && <Loader2 size={14} className="animate-spin" />} Ask us to set one up
      </button>
      {problem && <p className="text-rose-700 dark:text-rose-400">{problem}</p>}
    </li>
  );
}
