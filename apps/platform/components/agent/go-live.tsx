"use client";

// "Go live" (owner 2026-12-03: sign up, build and test free; pay at the point of going live). One button, one path:
//   free plan → the upgrade sheet → Stripe Checkout → back here with ?golive=1, which carries on by itself →
//   no number yet → "Give it a phone number" (one of theirs, which agents can share, or a new one: the first comes with the plan) →
//   live. A campaign that sent them here (?back=/campaigns/…) gets them back once the agent is live.
// Members can't pay or buy: the upgrade sheet lets them ask the owners. A number that needs documents (Australia…)
// is asked of the team for this agent and goes straight onto it when it's ready.

import { Loader2, Phone, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { goLiveBlock, onFreePlan } from "@outreach/core/billing";
import { agentsOn, answererOf, canCall, namesOf } from "@outreach/core/numbers";
import type { Flow, PhoneNumber } from "@outreach/core/types";
import { setAgentNumber } from "@/lib/actions";
import { takeGoLive } from "@/lib/pick-number";
import { useApp } from "@/lib/store";
import { openUpgrade } from "@/lib/upgrade";
import { useBilling } from "../billing";
import { GetNumber, describeNumber } from "../numbers/number-picker";
import { Sheet } from "../ui";

export function GoLiveButton({ flow, blocked, busy, publish }: { flow: Flow; blocked: string | null; busy: boolean; publish: () => Promise<boolean> }) {
  const app = useApp();
  const router = useRouter();
  const { data: billing } = useBilling();
  const [picking, setPicking] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const back = useRef<string | null>(null);
  const resumed = useRef(false);
  const name = flow.name.trim() || "this agent";
  const current = app.numbers.find((n) => n.id === flow.numberId);
  const hasNumber = Boolean(current && canCall(current));
  // Numbers no agent uses first: those answer as this agent at once.
  const others = (id: string) => agentsOn(app.flows, id, flow.id);
  const own = app.numbers.filter(canCall).sort((a, b) => Number(others(a.id).length > 0) - Number(others(b.id).length > 0));
  /** What picking this number means, when other agents are on it already. */
  const sharing = (n: PhoneNumber) => {
    if (!others(n.id).length) return null;
    const who = answererOf(n, app.flows);
    return `Used by ${namesOf(others(n.id))} too${n.outboundOnly ? "" : who ? `. ${who.name} answers calls to it` : ". Nobody answers calls to it"}`;
  };

  const finish = async () => {
    if (!(await publish())) return;
    const to = back.current;
    back.current = null;
    if (to) router.push(to);
  };

  const start = async () => {
    if (!billing) return;
    setProblem(null);
    if (onFreePlan(billing)) {
      openUpgrade({ title: `Put ${name} live`, reason: goLiveBlock(billing) ?? undefined, next: `/agents/${flow.id}?golive=1${back.current ? `&back=${encodeURIComponent(back.current)}` : ""}`, what: `put ${name} live` });
      return;
    }
    if (!hasNumber) {
      setPicking(true);
      return;
    }
    await finish();
  };

  // Back from Checkout, or sent by a campaign (?golive=1&back=…): carry on once billing is known (lib/pick-number.ts).
  useEffect(() => {
    if (resumed.current || !billing) return;
    resumed.current = true;
    const go = takeGoLive(flow.id);
    if (!go) return;
    back.current = go.back;
    if (flow.status !== "live" && !blocked) void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when billing first loads
  }, [billing]);

  /** Put this number on the agent, then live. */
  const assignNumber = async (numberId: string) => {
    setWorking(true);
    setProblem(null);
    try {
      await setAgentNumber(flow.id, numberId);
      setPicking(false);
      await finish();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That number couldn't be given to it. Try again.");
    } finally {
      setWorking(false);
    }
  };

  const free = billing ? onFreePlan(billing) : false;
  const firstNumber = !app.numbers.some((n) => n.real);
  return (
    <>
      <button type="button" className="btn-primary h-8" disabled={Boolean(blocked) || busy || working || !billing} title={blocked ?? (free ? "Going live needs the Minti plan" : undefined)} onClick={() => void start()}>
        {busy || working ? <Loader2 size={14} className="animate-spin" /> : free ? <Sparkles size={14} /> : null}
        {busy ? "Going live…" : "Go live"}
      </button>
      <Sheet open={picking} onClose={() => setPicking(false)} title={`Give ${name} a phone number`}>
        <p className="mb-4 text-sm text-fg-2">
          It calls from this number{flow.direction === "outbound" ? "" : " and can answer calls to it"}. {own.some((n) => others(n.id).length) ? "Agents can share a number, so it doesn't need a new one." : ""} {firstNumber ? "Your plan comes with one, at no extra charge." : ""}
        </p>
        {own.length > 0 && (
          <section className="mb-6">
            <div className="label">Your numbers</div>
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
              {own.map((n) => (
                <li key={n.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Phone size={15} className="shrink-0 text-fg-3" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-sm font-medium">{n.display}</span>
                    <span className="block truncate text-xs text-fg-3">{describeNumber(n)}</span>
                    {sharing(n) && <span className="block text-xs text-fg-3">{sharing(n)}</span>}
                  </span>
                  <button type="button" className="btn-secondary h-8 px-3 text-sm" disabled={working} onClick={() => void assignNumber(n.id)}>
                    Use this one
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {billing?.canManage || !billing?.required ? (
          <section>
            {own.length > 0 && <div className="label">Or get a new one</div>}
            <GetNumber forAgent={{ id: flow.id, name }} onAdded={(n) => void assignNumber(n.id)} />
          </section>
        ) : (
          own.length === 0 && <p className="rounded-lg bg-subtle px-3.5 py-2.5 text-sm text-fg-2">Only owners and admins can get a number. Ask one to get it, then press Go live.</p>
        )}
        {working && (
          <p className="mt-4 flex items-center gap-2 text-sm text-fg-2" role="status">
            <Loader2 size={14} className="animate-spin" /> Putting {name} live…
          </p>
        )}
        {problem && <p className="mt-4 text-sm text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
      </Sheet>
    </>
  );
}
