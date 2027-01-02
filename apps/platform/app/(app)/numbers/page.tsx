"use client";

// Every number in the workspace, the agents using it (they can share one, owner 2027-01-02) and who answers it: your own numbers (owner
// 2026-12-02: one comes with the subscription, extra ones 10 a month, any country), the shared Minti line
// (makes calls, doesn't take them) and any old sample numbers. A number can be given to an
// agent that has none, right in its row; one no agent uses can be released; the Minti line can't be released.

import { Inbox, Phone, Plus, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { relativeTime } from "@outreach/core/format";
import { agentsOn, takesCalls } from "@outreach/core/numbers";
import type { Flow, PhoneNumber } from "@outreach/core/types";
import { releaseNumber, setAgentNumber } from "@/lib/actions";
import { agentsWithoutNumber, canGive } from "@/lib/numbers-view";
import { NUMBER_PARAMS, numberLink, numberWanted, type NumberWanted } from "@outreach/core/app-links";
import { takeFromAddress } from "@/lib/from-link";
import { takePickRequest } from "@/lib/pick-number";
import { me, useApp, useCanManage } from "@/lib/store";
import { PLAN, money, onFreePlan } from "@outreach/core/billing";
import { openUpgrade } from "@/lib/upgrade";
import { useBilling } from "@/components/billing";
import { Confirm } from "@/components/confirm";
import { GetNumber, byUse, describeNumber, numberNote } from "@/components/numbers/number-picker";
import { WaitingRequests } from "@/components/numbers/number-requests";
import { WhoAnswers } from "@/components/numbers/who-answers";
import { EmptyState, PageHeader, Sheet } from "@/components/ui";

// What a free-plan workspace reads here: a number isn't theirs yet, the plan brings it (review 2026-12-16:
// "Your first number comes with your plan" read as already having one, and the button opened an upgrade).
const PLAN_LINE = "Phone numbers come with the Minti plan. The first one is included.";

export default function NumbersPage() {
  const app = useApp();
  const [getting, setGetting] = useState(false);
  // The last release: the number that went, or why it didn't.
  const [released, setReleased] = useState<string | null>(null);
  const [releaseProblem, setReleaseProblem] = useState<string | null>(null);
  // The number just got, so the line above the table can ask which agent uses it and follow the answer.
  const [added, setAdded] = useState<{ id: string; display: string } | null>(null);
  const mine = app.numbers.filter((n) => n.real).length;
  // Getting and releasing numbers is for owners and admins (the API answers 403 to members).
  const canManage = useCanManage();

  // After Checkout, and from Home's "Pick your phone number": open Get a number.
  useEffect(() => {
    if (takePickRequest() && canManage) setGetting(true);
  }, [canManage]);
  const numbers = [...app.numbers].sort(byUse);
  const free = numbers.filter((n) => !agentsOn(app.flows, n.id).length).length;
  // What each of your own numbers costs: the oldest comes with the plan, the rest are extra (none for workspaces that don't pay).
  const { data: billing } = useBilling();
  // Numbers come with the plan (owner 2026-12-03): on the free plan, Get a number is the way up, and back here after.
  const onFree = billing ? onFreePlan(billing) : false;
  // A link that says which number they're after (core app-links.ts) opens that search, or the plan it comes with and
  // then the search.
  const [wanted, setWanted] = useState<NumberWanted | null>(null);
  useEffect(() => {
    const asked = takeFromAddress(NUMBER_PARAMS, numberWanted);
    if (asked) setWanted(asked);
  }, []);
  useEffect(() => {
    if (!wanted || !canManage || !billing) return;
    if (!onFree) return setGetting(true);
    openUpgrade({ title: "Get a phone number", reason: PLAN_LINE, next: numberLink(wanted), what: "get a phone number" });
    setWanted(null);
  }, [wanted, canManage, billing, onFree]);
  const stopGetting = () => {
    setGetting(false);
    setWanted(null);
  };
  const getNumber = () => (onFree ? openUpgrade({ title: "Get a phone number", reason: PLAN_LINE, next: "/numbers?included=1", what: "get a phone number" }) : setGetting(true));
  // On the free plan the button says what the click does (it opens the upgrade, not the number search).
  const getButton = (
    <button type="button" className="btn-primary" onClick={getNumber}>
      {onFree ? <><Sparkles size={14} /> Upgrade to get a number</> : <><Plus size={14} /> Get a number</>}
    </button>
  );
  const included = [...app.numbers].filter((n) => n.real).sort((a, b) => a.addedAt.localeCompare(b.addedAt))[0]?.id;
  const priceOf = (n: (typeof numbers)[number]) => (!n.real || !billing?.required ? null : n.id === included ? "Included in your plan" : `${money(PLAN.extraNumberMonthly, billing.currency)} a month`);
  // The plan's number is still to be picked: the panel says so (it's the same Get a number).
  const picking = mine === 0 && Boolean(billing?.required);
  // Who a number nobody uses can be given to, right here: agents with no number (lib/numbers-view.ts).
  const unassigned = agentsWithoutNumber(app.flows, app.numbers);
  const addedOwner = added ? agentsOn(app.flows, added.id)[0] : undefined;

  const release = async (n: PhoneNumber) => {
    setReleased(null);
    setReleaseProblem(null);
    try {
      await releaseNumber(n.id);
      setReleased(`${n.display} was released.`);
      if (added?.id === n.id) setAdded(null);
    } catch (err) {
      setReleaseProblem(err instanceof Error ? err.message : "It couldn't be released. Try again.");
    }
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Numbers"
        subtitle={mine ? "Agents can share a number: they all call from it, and you pick who answers it." : onFree ? PLAN_LINE : billing?.required === false ? "A number of your own makes and answers calls. Your agents can share it." : "Your first number comes with your plan. It makes and answers calls, and your agents can share it."}
        actions={
          <>
            {me()?.team && <Link href="/numbers/requests" className="btn-ghost"><Inbox size={14} /> Requests (team)</Link>}
            {canManage && getButton}
          </>
        }
      />
      {/* Members see the list without its buttons: say why, so it doesn't look broken. */}
      {!canManage && <p className="-mt-3 mb-4 text-sm text-fg-3">Only owners and admins can get or release numbers.</p>}
      <Sheet open={getting && canManage} onClose={stopGetting} title={picking ? "Pick your phone number" : "Get a number"}>
        {picking && (
          <p className="mb-4 rounded-lg bg-accent/10 px-3 py-2.5 text-sm text-fg-2">
            {billing?.active ? "You're subscribed. " : ""}Your plan comes with one phone number, at no extra charge. Pick where it&apos;s from; your agents can share it.
          </p>
        )}
        {mine > 0 && <p className="mb-4 text-sm text-fg-2">Your agents can share the {mine === 1 ? "number" : "numbers"} you have. Another one is for a second country or city, or an agent that needs its own line to answer.</p>}
        <GetNumber
          wanted={wanted}
          onAdded={(n) => {
            stopGetting();
            setReleased(null);
            setAdded({ id: n.id, display: n.display });
          }}
        />
      </Sheet>
      <WaitingRequests />
      {/* A number does nothing until an agent has it: the next step is asked for here, not left to the agent's Config. */}
      {added && (
        <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
          <span role="status">
            <span className="text-emerald-700 dark:text-emerald-400">{added.display} is yours.</span>{" "}
            <span className="text-fg-2">
              {addedOwner ? (
                <><Link href={`/agents/${addedOwner.id}`} className="font-medium text-accent hover:underline">{addedOwner.name}</Link> uses it now.</>
              ) : unassigned.length > 0 ? (
                "Which agent should use it?"
              ) : app.flows.length > 0 ? (
                <>Every agent already has a number. To use this one, pick it on an agent&apos;s Overview. <Link href="/agents" className="font-medium text-accent hover:underline">Your agents</Link></>
              ) : (
                <><Link href="/agents" className="font-medium text-accent hover:underline">Create an agent</Link> to use it.</>
              )}
            </span>
          </span>
          {!addedOwner && unassigned.length > 0 && <GiveToAgent numberId={added.id} display={added.display} agents={unassigned} className="w-full sm:w-56" />}
        </div>
      )}
      {released && <p className="mb-3 text-sm text-fg-2" role="status">{released}</p>}
      {releaseProblem && <p className="mb-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{releaseProblem}</p>}
      {numbers.length === 0 ? (
        <EmptyState
          icon={<Phone size={20} />}
          title="No numbers yet"
          body={canManage ? (onFree ? PLAN_LINE : "Get your first number: it comes with your plan.") : "An owner or admin of this workspace can get one."}
          action={canManage ? getButton : undefined}
        />
      ) : (
        <>
          <p className="mb-2 text-xs text-fg-3">{numbers.length} {numbers.length === 1 ? "number" : "numbers"} · {free} not in use</p>
          <div className="card overflow-hidden">
            {/* On phones each number is a block: the number, then its agents and who answers, full width (side by side the menus were cut off). */}
            <table className="w-full text-sm max-sm:block sm:table-fixed">
              <thead className="bg-subtle/60 text-left max-sm:hidden">
                <tr>
                  <th className="metric-label px-4 py-2.5 font-normal">Number</th>
                  <th className="metric-label px-4 py-2.5 font-normal">Agents</th>
                  <th className="metric-label hidden w-32 px-4 py-2.5 font-normal sm:table-cell">Added</th>
                  <th className="w-14 px-2 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line max-sm:block">
                {numbers.map((n) => {
                  const on = agentsOn(app.flows, n.id);
                  const note = numberNote(n);
                  return (
                    <tr key={n.id} className="align-top max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto]">
                      <td className="px-4 py-3">
                        <span className="block truncate font-mono font-medium">{n.display}</span>
                        {note ? (
                          <>
                            <span className="block text-xs font-medium text-fg-2">{note.label}</span>
                            <span className="block text-xs text-fg-3">{note.text}</span>
                          </>
                        ) : (
                          <span className="block truncate text-xs text-fg-3">{[describeNumber(n), priceOf(n)].filter(Boolean).join(" · ")}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 max-sm:order-last max-sm:col-span-2 max-sm:pt-0">
                        {on.length > 0 ? (
                          <div className="space-y-2.5">
                            <ul className="space-y-1">
                              {on.map((f) => <li key={f.id}><Link href={`/agents/${f.id}`} className="block truncate font-medium hover:underline">{f.name}</Link></li>)}
                            </ul>
                            {takesCalls(n) && <WhoAnswers number={n} compact />}
                            {canGive(n) && unassigned.length > 0 && <GiveToAgent numberId={n.id} display={n.display} agents={unassigned} another />}
                          </div>
                        ) : canGive(n) && unassigned.length > 0 ? (
                          <GiveToAgent numberId={n.id} display={n.display} agents={unassigned} />
                        ) : (
                          <>
                            <span className="text-fg-3">Not in use</span>
                            {canGive(n) && (
                              <span className="block text-xs text-fg-3">
                                {app.flows.length > 0 ? "Every agent already has a number. To use this one, pick it on an agent's Overview." : <><Link href="/agents" className="font-medium text-accent hover:underline">Create an agent</Link> to use it.</>}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="hidden px-4 py-3 text-fg-3 sm:table-cell">{relativeTime(n.addedAt)}</td>
                      <td className="px-2 py-3 text-right">
                        {canManage && !on.length && !n.shared && (
                          <Confirm
                            danger
                            trigger={<button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" aria-label={`Release ${n.display}`}><Trash2 size={15} /></button>}
                            title={`Release ${n.display}?`}
                            body={n.real ? "It goes back to the phone company and stops costing you. Calls to it stop, and you may not get it back." : "It leaves your workspace and may not be available again."}
                            action="Release"
                            onConfirm={() => void release(n)}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * "Give to an agent…" (or "Add another agent…" on one that's used): picking an agent saves at once (the same route the agent's
 * Config uses), and the row then shows the agent. Only agents with no number are listed; a refusal (the agent
 * is being built, someone else just changed it) is said under the control.
 */
function GiveToAgent({ numberId, display, agents, another, className }: { numberId: string; display: string; agents: Pick<Flow, "id" | "name">[]; another?: boolean; className?: string }) {
  const [picked, setPicked] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const give = async (agentId: string) => {
    if (!agentId) return;
    setPicked(agentId);
    setProblem(null);
    try {
      await setAgentNumber(agentId, numberId);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That number couldn't be given to it. Try again.");
    } finally {
      setPicked("");
    }
  };
  return (
    <div className={className}>
      {/* `field` keeps 16 px text on phones (smaller makes iOS zoom the page on focus) and 14 px from sm up. */}
      <select className="field h-8" value={picked} disabled={Boolean(picked)} aria-label={`Give ${display} to an agent`} onChange={(e) => void give(e.target.value)}>
        <option value="">{another ? "Add another agent…" : "Give to an agent…"}</option>
        {agents.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
      {problem && <p className="mt-1 text-xs text-rose-700 dark:text-rose-400" role="alert">{problem}</p>}
    </div>
  );
}
