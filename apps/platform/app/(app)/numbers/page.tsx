"use client";

// Every number in the workspace and the agent using it (one agent per number): your own numbers (owner
// 2026-12-02: one comes with the subscription, extra ones 10 a month, any country), the shared Lisna line
// (makes calls, doesn't take them) and any old sample numbers. A number no agent uses can be released;
// the Lisna line can't.

import { Inbox, Phone, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { relativeTime } from "@outreach/core/format";
import { numberOwner } from "@outreach/core/numbers";
import { releaseNumber } from "@/lib/actions";
import { me, useApp } from "@/lib/store";
import { PLAN, money } from "@outreach/core/billing";
import { useBilling } from "@/components/billing";
import { GetNumber, byUse, describeNumber } from "@/components/numbers/number-picker";
import { WaitingRequests } from "@/components/numbers/number-requests";
import { Popover } from "@/components/popover";
import { EmptyState, PageHeader, Sheet } from "@/components/ui";

export default function NumbersPage() {
  const app = useApp();
  const [releasing, setReleasing] = useState<string | null>(null);
  const [getting, setGetting] = useState(false);
  const [released, setReleased] = useState<string | null>(null);
  const mine = app.numbers.filter((n) => n.real).length;
  const numbers = [...app.numbers].sort(byUse);
  const free = numbers.filter((n) => !numberOwner(app.flows, n.id)).length;
  // What each of your own numbers costs: the oldest comes with the plan, the rest are extra (none for workspaces that don't pay).
  const { data: billing } = useBilling();
  const included = [...app.numbers].filter((n) => n.real).sort((a, b) => a.addedAt.localeCompare(b.addedAt))[0]?.id;
  const priceOf = (n: (typeof numbers)[number]) => (!n.real || !billing?.required ? null : n.id === included ? "Included in your plan" : `${money(PLAN.extraNumberMonthly, billing.currency)} a month`);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Numbers"
        subtitle={mine ? "Each number belongs to one agent at a time. Your own numbers make and answer calls." : "Your first number comes with your plan. It makes and answers calls for the agent you give it to."}
        actions={
          <>
            {me()?.team && <Link href="/numbers/requests" className="btn-ghost"><Inbox size={14} /> Requests (team)</Link>}
            <button type="button" className="btn-primary" onClick={() => setGetting(true)}><Plus size={14} /> Get a number</button>
          </>
        }
      />
      <Sheet open={getting} onClose={() => setGetting(false)} title="Get a number">
        <GetNumber onAdded={() => setGetting(false)} />
      </Sheet>
      <WaitingRequests />
      {released && <p className="mb-3 text-sm text-rose-700 dark:text-rose-400" role="alert">{released}</p>}
      {numbers.length === 0 ? (
        <EmptyState icon={<Phone size={20} />} title="No numbers yet" body="Get your first number: it comes with your plan." action={<button type="button" className="btn-primary" onClick={() => setGetting(true)}><Plus size={14} /> Get a number</button>} />
      ) : (
        <>
          <p className="mb-2 text-xs text-fg-3">{numbers.length} {numbers.length === 1 ? "number" : "numbers"} · {free} not in use</p>
          <div className="card overflow-hidden">
            <table className="w-full table-fixed text-sm">
              <thead className="bg-subtle/60 text-left">
                <tr>
                  <th className="metric-label px-4 py-2.5 font-normal">Number</th>
                  <th className="metric-label px-4 py-2.5 font-normal">Agent</th>
                  <th className="metric-label hidden w-32 px-4 py-2.5 font-normal sm:table-cell">Added</th>
                  <th className="w-14 px-2 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {numbers.map((n) => {
                  const owner = numberOwner(app.flows, n.id);
                  return (
                    <tr key={n.id}>
                      <td className="px-4 py-3">
                        <span className="block truncate font-mono font-medium">{n.display}</span>
                        <span className="block truncate text-xs text-fg-3">{[describeNumber(n), priceOf(n)].filter(Boolean).join(" · ")}</span>
                      </td>
                      <td className="px-4 py-3">
                        {owner ? <Link href={`/agents/${owner.id}`} className="block truncate font-medium hover:underline">{owner.name}</Link> : <span className="text-fg-3">Not in use</span>}
                      </td>
                      <td className="hidden px-4 py-3 text-fg-3 sm:table-cell">{relativeTime(n.addedAt)}</td>
                      <td className="px-2 py-3 text-right">
                        {!owner && !n.shared && (
                          <Popover
                            align="end"
                            className="w-64"
                            open={releasing === n.id}
                            onOpenChange={(o) => setReleasing(o ? n.id : null)}
                            trigger={<button type="button" className="btn-icon h-8 w-8 hover:text-rose-600" aria-label={`Release ${n.display}`}><Trash2 size={15} /></button>}
                          >
                            <div className="text-sm font-medium">Release {n.display}?</div>
                            <p className="mt-1 text-xs text-fg-3">{n.real ? "It goes back to the phone company and stops costing you. Calls to it stop, and you may not get it back." : "It leaves your workspace and may not be available again."}</p>
                            <div className="mt-3 flex justify-end gap-2">
                              <button type="button" className="btn-ghost h-8 px-3 text-sm" onClick={() => setReleasing(null)}>Keep</button>
                              <button
                                type="button"
                                className="btn-primary h-8 px-3 text-sm"
                                onClick={async () => {
                                  try {
                                    setReleased(null);
                                    await releaseNumber(n.id);
                                  } catch (err) {
                                    setReleased(err instanceof Error ? err.message : "It couldn't be released. Try again.");
                                  } finally {
                                    setReleasing(null);
                                  }
                                }}
                              >
                                Release
                              </button>
                            </div>
                          </Popover>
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
