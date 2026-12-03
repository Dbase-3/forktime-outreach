// The agent's setup while it's being built or practised (owner 2026-12-03: "lock it so nothing gets messed up").
// A disabled <fieldset> turns off every field, button, switch and dropdown inside it at once, for the mouse and the
// keyboard, without each pane having to know. It draws no box of its own (`contents`), so layouts don't move, and
// scrolling still works. Text stays fully readable: people read the agent while they wait (.locked-fields in
// globals.css). Things that must keep working while locked (tabs, opening a step, Preview) stay outside it.

import type { ReactNode } from "react";

export function LockedFields({ locked, children }: { locked: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={locked} className="locked-fields contents">
      {children}
    </fieldset>
  );
}
