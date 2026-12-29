"use client";

// The frame around every page. Desktop: sidebar and a breadcrumb bar. Phones: top bar plus bottom tabs.
// ⌘K search works everywhere.

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { BarChart3, BookOpen, Check, CircleHelp, Home, Loader2, LogOut, Megaphone, Monitor, Moon, MoreHorizontal, Phone, PhoneCall, Plug, Plus, Search, Settings, Sun, Users, Workflow, type LucideIcon } from "lucide-react";
import { MintiLogo } from "./brand";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { BillingGate, MinutesLeft, useLiveHeld } from "./billing";
import { boot, dismissSaveProblem, flush, loadWorkspace, me, useApp, useSaveProblem, useSaving, useStatus } from "@/lib/store";
import { WORKSPACE_PARAM } from "@outreach/core/app-links";
import { request, ws } from "@/lib/api";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import type { AppState } from "@outreach/core/types";
import { CommandPalette, useCommandPalette } from "./command-palette";
import { SkeletonFor } from "./skeleton";
import { HelpSheet } from "./help";
import { SETTINGS_PAGES } from "./settings/settings-ui";
import { Notice, NOTICE_BUTTON, Sheet } from "./ui";
import { livePoll, useLiveConnected, useLiveUpdates } from "@/lib/live";
import { SetupPill } from "./setup-pill";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  tab: boolean;
}

const NAV_GROUPS: { title: string | null; items: NavItem[] }[] = [
  {
    title: null,
    items: [
      { href: "/", label: "Home", icon: Home, tab: true },
      { href: "/calls", label: "Calls", icon: PhoneCall, tab: true },
      { href: "/analytics", label: "Analytics", icon: BarChart3, tab: false },
    ],
  },
  {
    title: "Build",
    items: [
      { href: "/agents", label: "Agents", icon: Workflow, tab: true },
      { href: "/campaigns", label: "Campaigns", icon: Megaphone, tab: true },
      { href: "/knowledge", label: "Knowledge", icon: BookOpen, tab: false },
    ],
  },
  {
    title: "Manage",
    items: [
      { href: "/contacts", label: "Contacts", icon: Users, tab: false },
      { href: "/numbers", label: "Numbers", icon: Phone, tab: false },
      { href: "/integrations", label: "Integrations", icon: Plug, tab: false },
      { href: "/settings", label: "Settings", icon: Settings, tab: false },
    ],
  },
];

const NAV = NAV_GROUPS.flatMap((group) => group.items);
const SEARCH_WORDS: Record<string, string> = { "/settings/billing": "billing subscription payment card invoice minutes upgrade", "/settings/calling": "calling hours do not call dnc", "/settings/team": "invite people members roles", "/settings/notifications": "emails alerts", "/settings/webhooks": "zapier make api", "/settings/assistants": "claude chatgpt mcp connector ai connect" };
// ⌘K also finds each settings page ("billing", "team"): they aren't in the sidebar, so search was the only miss.
const SEARCH_PAGES = [...NAV, ...SETTINGS_PAGES.flatMap((g) => g.pages).filter((p) => p.href !== "/settings").map((p) => ({ href: p.href, label: p.label, icon: p.icon, hint: "Settings", words: SEARCH_WORDS[p.href] }))];
const TABS = ["/", "/agents", "/campaigns", "/calls"].map((href) => NAV.find((item) => item.href === href) as NavItem);

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Shell({ children }: { children: ReactNode }) {
  const status = useStatus();
  const pathname = usePathname();
  const router = useRouter();
  const [searchOpen, setSearchOpen] = useCommandPalette();
  const [helpOpen, setHelpOpen] = useState(false);
  // The agent editor is a full-screen workspace (split screen), not a page.
  const fullBleed = /^\/agents\/[^/]+/.test(pathname) && !pathname.startsWith("/agents/build/");
  // Redirect only on what this visit's own load found: the status left over from an
  // earlier load ("no workspace" just before one was created) sent people back to
  // /welcome in a loop.
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    void boot().finally(() => setChecked(true));
  }, []);
  useEffect(() => {
    if (!checked) return;
    if (status.phase === "signed_out") router.replace(`/sign-in?next=${encodeURIComponent(pathname + window.location.search)}`);
    if (status.phase === "no_workspace") router.replace("/welcome");
  }, [checked, status.phase, router, pathname]);
  // Left a link they couldn't open for a page of their own: load their workspace.
  useEffect(() => {
    if (status.phase === "elsewhere" && !new URLSearchParams(window.location.search).has(WORKSPACE_PARAM)) void boot();
  }, [status.phase, pathname]);
  const ready = status.phase === "ready";
  return (
    <div className="min-h-dvh lg:pl-60">
      <Sidebar onSearch={() => setSearchOpen(true)} onHelp={() => setHelpOpen(true)} />
      <MobileTopBar onSearch={() => setSearchOpen(true)} ready={ready} />
      {ready && <Breadcrumbs />}
      {ready && <TabTitle />}
      {ready && <LiveUpdates />}
      <SaveProblem />
      <main className={fullBleed ? "w-full" : "mx-auto w-full max-w-[1180px] px-4 pb-28 pt-5 sm:px-6 lg:px-10 lg:pb-14 lg:pt-8"}>
        {ready ? <Suspense fallback={null}><BillingGate>{children}</BillingGate></Suspense> : status.phase === "elsewhere" ? <LinkElsewhere /> : status.phase === "error" ? <LoadProblem message={status.message} /> : <SkeletonFor pathname={pathname} />}
      </main>
      <BottomTabs onHelp={() => setHelpOpen(true)} />
      {ready && <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} pages={SEARCH_PAGES} />}
      {ready && <HelpSheet open={helpOpen} onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

/** The link is for a workspace this person isn't in: most often they're signed in with another email. */
function LinkElsewhere() {
  const again = `/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <p className="text-base font-medium">This link is for another business</p>
      <p className="mt-1 text-sm text-fg-3">You&apos;re signed in as {me()?.user.email}, which isn&apos;t in it.</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Link href={again} className="btn-primary">Use a different email</Link>
        {/* A full load: the shell picks the workspace again, without the link's. */}
        <a href="/" className="btn-secondary">Go to Minti</a>
      </div>
    </div>
  );
}

function LoadProblem({ message }: { message: string }) {
  return (
    <div className="mx-auto max-w-md py-24 text-center">
      <p className="text-sm font-medium">The workspace didn&apos;t load</p>
      <p className="mt-1 text-sm text-fg-3">{message}</p>
      <button type="button" className="btn-secondary mt-4" onClick={() => void boot()}>Try again</button>
    </div>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2">
      <MintiLogo size={24} />
    </Link>
  );
}

// ---- Desktop sidebar ----

function Sidebar({ onSearch, onHelp }: { onSearch: () => void; onHelp: () => void }) {
  const pathname = usePathname();
  // The shortcut as this keyboard has it (it read ⌘K on Windows too). Set after mount: the server can't know.
  const [mac, setMac] = useState(true);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-background lg:flex">
      <div className="flex h-12 items-center border-b border-line px-4">
        <Brand />
      </div>
      <div className="px-3 pt-3">
        <button type="button" onClick={onSearch} className="flex h-8 w-full items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-sm text-fg-4 transition-colors hover:border-line-strong hover:text-fg-3">
          <Search size={14} />
          <span className="flex-1 text-left">Search</span>
          <kbd className="kbd">{mac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pt-4">
        {NAV_GROUPS.map((group, i) => (
          <div key={group.title ?? i}>
            {group.title && <div className="eyebrow mb-1.5 px-2.5">{group.title}</div>}
            <div className="space-y-px">
              {group.items.map((item) => (
                <div key={item.href}>
                  <NavLink item={item} active={isActive(pathname, item.href)} exact={pathname === item.href} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="space-y-2 border-t border-line p-3">
        <button type="button" onClick={onHelp} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-fg-3 outline-none transition-colors hover:bg-subtle hover:text-fg focus-visible:ring-[3px] focus-visible:ring-accent/30">
          <CircleHelp size={16} strokeWidth={1.8} className="text-fg-4" aria-hidden />
          Help
        </button>
        <ThemeSwitch />
        <WorkspaceCard />
      </div>
    </aside>
  );
}

function NavLink({ item, active, exact }: { item: NavItem; active: boolean; exact: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={clsx(
        "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
        active && exact ? "bg-muted font-medium text-fg" : active ? "font-medium text-fg hover:bg-subtle" : "text-fg-3 hover:bg-subtle hover:text-fg",
      )}
    >
      <Icon size={16} strokeWidth={active ? 2.2 : 1.8} className={active ? "text-fg" : "text-fg-4"} />
      {item.label}
    </Link>
  );
}

const THEMES: { value: ThemeChoice; icon: LucideIcon; label: string }[] = [
  { value: "light", icon: Sun, label: "Light" },
  { value: "system", icon: Monitor, label: "Match device" },
  { value: "dark", icon: Moon, label: "Dark" },
];

function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="flex items-center justify-between px-1">
      <span className="text-xs text-fg-3">Theme</span>
      <div className="inline-flex rounded-md border border-line p-0.5">
        {THEMES.map(({ value, icon: Icon, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => setTheme(value)}
            aria-label={label}
            title={label}
            className={clsx("flex h-6 w-7 items-center justify-center rounded transition-colors", theme === value ? "bg-muted text-fg" : "text-fg-4 hover:text-fg")}
          >
            <Icon size={13} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Switching workspace and signing out: the sidebar's workspace card and the phones' More sheet both use these. */
function useWorkspaceActions() {
  const queries = useQueryClient();
  const router = useRouter();
  const signOut = async () => {
    await flush();
    await request("/auth/logout", { method: "POST" });
    queries.clear();
    router.replace("/sign-in");
  };
  const switchTo = async (id: string) => {
    await flush();
    queries.clear();
    await loadWorkspace(id);
    router.push("/");
  };
  return { mine: me()?.workspaces ?? [], email: me()?.user.email ?? "", signOut, switchTo };
}

/** The workspace, a switcher when there's more than one, and sign out. */
function WorkspaceCard() {
  const { settings, numbers, flows, workspace } = useApp();
  const saving = useSaving();
  const [open, setOpen] = useState(false);
  const { mine, email, signOut, switchTo } = useWorkspaceActions();
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-subtle" aria-expanded={open}>
        <span className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface text-2xs font-semibold text-fg-2">
          {(settings.businessName || workspace.name).slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{settings.businessName || workspace.name}</span>
          <span className="block truncate font-mono text-2xs text-fg-3">{saving ? "Saving…" : `${numbers.length} ${numbers.length === 1 ? "number" : "numbers"} · ${flows.length} ${flows.length === 1 ? "agent" : "agents"}`}</span>
        </span>
        <span className={clsx("h-1.5 w-1.5 rounded-full", saving ? "animate-pulse bg-amber-500" : "bg-emerald-500")} title={saving ? "Saving" : "Saved"} />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 right-0 mb-1 rounded-xl border border-line bg-surface p-1.5 shadow-pop">
          {mine.length > 1 && (
            <>
              <div className="metric-label px-2 py-1">Workspaces</div>
              {mine.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className={clsx("flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted", w.id === workspace.id && "font-medium")}
                  onClick={() => {
                    setOpen(false);
                    void switchTo(w.id);
                  }}
                >
                  {w.name}
                  {w.id === workspace.id && <span className="text-xs text-fg-3">current</span>}
                </button>
              ))}
              <div className="my-1 border-t border-line" />
            </>
          )}
          <Link href="/settings" onClick={() => setOpen(false)} className="block rounded-md px-2 py-1.5 text-sm hover:bg-muted">Settings and team</Link>
          <Link href="/welcome" onClick={() => setOpen(false)} className="block rounded-md px-2 py-1.5 text-sm hover:bg-muted">New workspace</Link>
          <button type="button" onClick={() => void signOut()} className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted">Sign out <span className="text-fg-3">· {email}</span></button>
        </div>
      )}
    </div>
  );
}

// ---- Breadcrumb bar (desktop) ----

const SECTION_LABELS: Record<string, string> = Object.fromEntries(NAV.map((n) => [n.href.slice(1), n.label]));

export function crumbsFor(pathname: string, app: Pick<AppState, "flows" | "campaigns" | "settings">): { label: string; href?: string }[] {
  const [section, id] = pathname.split("/").filter(Boolean);
  const crumbs: { label: string; href?: string }[] = [{ label: app.settings.businessName, href: "/" }];
  if (!section) return [...crumbs, { label: "Overview" }];
  // /team has no page of its own (only the Minti team's pages under it).
  crumbs.push({ label: section === "team" ? "Minti team" : SECTION_LABELS[section] ?? section, href: id && section !== "team" ? `/${section}` : undefined });
  if (!id) return crumbs;
  const PAGES: Record<string, string> = { "settings/billing": "Plan and usage", "settings/calling": "Calling", "settings/team": "Team", "settings/notifications": "Notifications", "settings/webhooks": "Webhooks", "settings/assistants": "AI assistants", "numbers/requests": "Number requests", "agents/build": "Building an agent" };
  const name = PAGES[`${section}/${id}`] ?? (section === "agents" ? app.flows.find((f) => f.id === id)?.name : section === "campaigns" ? app.campaigns.find((c) => c.id === id)?.name : undefined);
  return [...crumbs, { label: name ?? "Not found" }];
}

/** The open workspace's live stream (lib/live.ts): screens refetch what changed. */
function LiveUpdates() {
  useLiveUpdates(useApp().workspace.id);
  return null;
}

function Breadcrumbs() {
  const app = useApp();
  const live = useLiveConnected();
  const pathname = usePathname();
  const crumbs = crumbsFor(pathname, app);
  const liveQuery = useQuery({ queryKey: ["live-calls", app.workspace.id], queryFn: () => ws<{ live: number }>("/calls/live"), enabled: Boolean(app.workspace.id), refetchInterval: livePoll(15000, live) });
  const liveNow = liveQuery.data?.live ?? 0;
  const held = useLiveHeld(); // the plan ended: nothing takes calls, so it never reads "Ready"
  return (
    <div className="sticky top-0 z-20 hidden h-12 items-center justify-between border-b border-line bg-background/80 px-10 backdrop-blur-md lg:flex">
      <nav className="flex min-w-0 items-center gap-1.5 text-sm">
        {crumbs.map((crumb, i) => (
          <span key={i} className="flex min-w-0 items-center gap-1.5">
            {i > 0 && <span className="text-fg-4">/</span>}
            {crumb.href && i < crumbs.length - 1 ? (
              <Link href={crumb.href} className="truncate text-fg-3 transition-colors hover:text-fg">{crumb.label}</Link>
            ) : (
              <span className="truncate font-medium text-fg">{crumb.label}</span>
            )}
          </span>
        ))}
      </nav>
      <div className="flex items-center gap-4">
        <SetupPill />
        <SaveStatus />
        <MinutesLeft />
        <span className="metric-label">Current status</span>
        <span className={clsx("flex items-center gap-1.5 font-mono text-2xs font-medium uppercase tracking-[0.08em]", held ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>
          <span className={clsx("h-1.5 w-1.5 rounded-[1px]", held ? "bg-amber-500" : "bg-emerald-500")} />
          {held ? "Paused · plan ended" : liveNow > 0 ? `${liveNow} on a call` : "Ready"}
        </span>
      </div>
    </div>
  );
}

// ---- Phones ----

function MobileTopBar({ onSearch, ready }: { onSearch: () => void; ready: boolean }) {
  const [theme, setTheme] = useTheme();
  const next: Record<ThemeChoice, ThemeChoice> = { system: "dark", dark: "light", light: "system" };
  const Icon = THEMES.find((t) => t.value === theme)?.icon ?? Monitor;
  return (
    <header className="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-line bg-background/80 px-4 backdrop-blur-md lg:hidden">
      <div className="flex min-w-0 items-center gap-2.5">
        <Brand />
        {ready && <SetupPill compact />}
      </div>
      <div className="flex items-center">
        <SaveStatus />
        <MinutesLeft compact />
        <button type="button" className="btn-icon" onClick={onSearch} aria-label="Search">
          <Search size={16} />
        </button>
        <button type="button" className="btn-icon" onClick={() => setTheme(next[theme])} aria-label="Change theme">
          <Icon size={16} />
        </button>
      </div>
    </header>
  );
}

function BottomTabs({ onHelp }: { onHelp: () => void }) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const extras = NAV.filter((item) => !item.tab);
  const extraActive = extras.some((item) => isActive(pathname, item.href));

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  return (
    <>
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-background/85 backdrop-blur-md lg:hidden">
        <div className="mx-auto grid max-w-md grid-cols-5">
          {TABS.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <Link key={href} href={href} className={clsx("flex flex-col items-center gap-1 pb-1.5 pt-2 text-2xs font-medium transition-colors", active ? "text-fg" : "text-fg-4")}>
                <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
                {label}
              </Link>
            );
          })}
          <button type="button" onClick={() => setMoreOpen(true)} className={clsx("flex flex-col items-center gap-1 pb-1.5 pt-2 text-2xs font-medium", extraActive ? "text-fg" : "text-fg-4")}>
            <MoreHorizontal size={20} />
            More
          </button>
        </div>
      </nav>
      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <div className="space-y-5">
          <div className="card divide-y divide-line overflow-hidden">
            {extras.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} className={clsx("flex h-12 items-center gap-3 px-4 text-base", isActive(pathname, href) ? "bg-subtle font-medium" : "")}>
                <Icon size={17} className="text-fg-3" />
                {label}
              </Link>
            ))}
            <button
              type="button"
              className="flex h-12 w-full items-center gap-3 px-4 text-left text-base"
              onClick={() => {
                setMoreOpen(false);
                onHelp();
              }}
            >
              <CircleHelp size={17} className="text-fg-3" />
              Help
            </button>
          </div>
          <MoreWorkspace onDone={() => setMoreOpen(false)} />
        </div>
      </Sheet>
    </>
  );
}

/** Phones have no sidebar: the More sheet carries the workspace card's switcher, New workspace and Sign out. */
function MoreWorkspace({ onDone }: { onDone: () => void }) {
  const { settings, workspace } = useApp();
  const { mine, email, signOut, switchTo } = useWorkspaceActions();
  if (!workspace.id) return null;
  const others = mine.filter((w) => w.id !== workspace.id);
  const initial = (name: string) => (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-xs font-semibold text-fg-2">{name.slice(0, 1).toUpperCase()}</span>
  );
  const current = settings.businessName || workspace.name;
  return (
    <div>
      <div className="eyebrow mb-1.5 px-1">Workspace</div>
      <div className="card divide-y divide-line overflow-hidden">
        <div className="flex h-12 items-center gap-3 bg-subtle px-4 text-base font-medium">
          {initial(current)}
          <span className="min-w-0 flex-1 truncate">{current}</span>
          <span className="text-sm font-normal text-fg-3">current</span>
        </div>
        {others.map((w) => (
          <button
            key={w.id}
            type="button"
            className="flex h-12 w-full items-center gap-3 px-4 text-left text-base"
            onClick={() => {
              onDone();
              void switchTo(w.id);
            }}
          >
            {initial(w.name)}
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            <span className="text-sm text-fg-3">Switch</span>
          </button>
        ))}
        <Link href="/welcome" className="flex h-12 items-center gap-3 px-4 text-base">
          <Plus size={17} className="text-fg-3" />
          New workspace
        </Link>
        <button
          type="button"
          className="flex h-12 w-full items-center gap-3 px-4 text-left text-base"
          onClick={() => {
            onDone();
            void signOut();
          }}
        >
          <LogOut size={17} className="text-fg-3" />
          <span className="min-w-0 flex-1 truncate">Sign out{email && <span className="text-fg-3"> · {email}</span>}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * "Saving…" then "Saved" (review 2026-12-16: pages save by themselves and nothing said so; the only sign was a 6 px
 * dot in the desktop sidebar, and phones had none). In the top bar on every size. Quiet: it shows for a moment after
 * a change and goes away. A save that failed says so in the banner below instead, never "Saved".
 */
function SaveStatus() {
  const saving = useSaving();
  const problem = useSaveProblem();
  const [shown, setShown] = useState<"saving" | "saved" | null>(null);
  const wasSaving = useRef(false);
  useEffect(() => {
    if (saving) {
      wasSaving.current = true;
      setShown("saving");
      return;
    }
    if (!wasSaving.current) return;
    wasSaving.current = false;
    if (problem) return setShown(null);
    setShown("saved");
    const timer = setTimeout(() => setShown(null), 2500);
    return () => clearTimeout(timer);
  }, [saving, problem]);
  return (
    <span role="status" aria-live="polite" className="flex items-center gap-1.5 whitespace-nowrap text-xs text-fg-3 max-lg:pr-1">
      {shown === "saving" && (
        <>
          <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> Saving…
        </>
      )}
      {shown === "saved" && (
        <>
          <Check size={13} className="text-emerald-700 dark:text-emerald-400" aria-hidden /> Saved
        </>
      )}
    </span>
  );
}

/** The browser tab says where you are ("Campaigns · Minti"): every tab used to read just "Minti". */
function TabTitle() {
  const app = useApp();
  const pathname = usePathname();
  const crumbs = crumbsFor(pathname, app);
  const page = crumbs[crumbs.length - 1]?.label;
  useEffect(() => {
    document.title = page && page !== "Overview" ? `${page} · Minti` : "Minti";
  }, [page]);
  return null;
}

/** Shown when a save fails or someone else's change was loaded: nothing is lost silently. */
function SaveProblem() {
  const problem = useSaveProblem();
  if (!problem) return null;
  return (
    <Notice bar role="alert" className="sm:px-6 lg:px-10" action={<button type="button" className={NOTICE_BUTTON} onClick={dismissSaveProblem}>Dismiss</button>}>
      {problem}
    </Notice>
  );
}
