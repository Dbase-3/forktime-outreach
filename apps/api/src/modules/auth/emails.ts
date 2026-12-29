// Minti's emails, in the product's own look (owner 2026-11-27): the yellow M and
// wordmark (2026-12-08), otherwise monochrome, hairline borders, rounded card, small mono upper-case
// labels. Tables and inline styles only (what every email app renders), a
// hidden preheader, and a plain-text version of each. The logo is a PNG served
// by the web app (apps/platform/public/email/minti-logo.png): Gmail won't show SVG.
// Anything a person typed (names, workspaces) is escaped.

// The app's light theme (apps/platform/app/globals.css), as hex.
const C = { page: "#f7f7f8", card: "#ffffff", line: "#e9e9ec", fg: "#0a0a0b", fg2: "#333339", fg3: "#505056", fg4: "#6b6b71", subtle: "#f7f7f8" };
// Single quotes only: these go inside style="..." attributes.
const SANS = `Geist, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;
const MONO = `'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

export interface Email {
  subject: string;
  html: string;
  text: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** Label and value rows (a call's details, what the caller said). */
const table = (items: [string, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border-top:1px solid ${C.line};">${items
    .map(
      ([k, v]) =>
        `<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:13px;line-height:20px;color:${C.fg3};vertical-align:top;width:38%;">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:14px;line-height:20px;color:${C.fg};vertical-align:top;">${esc(v)}</td></tr>`,
    )
    .join("")}</table>`;
const heading = (s: string) => `<p style="margin:0 0 8px;font-family:${MONO};font-size:11px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${C.fg4};">${esc(s)}</p>`;

function layout(o: { appUrl: string; preheader: string; label: string; title: string; body: string; to: string }): string {
  const logo = `${o.appUrl.replace(/\/$/, "")}/email/minti-logo.png`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(o.title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@500&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-font-smoothing:antialiased;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(o.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
  <tr><td align="center" style="padding:40px 16px;">
    <table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:480px;">
      <tr><td style="padding:0 4px 24px;">
        <img src="${logo}" width="88" height="32" alt="Minti" style="display:block;border:0;outline:none;width:88px;height:32px;">
      </td></tr>
      <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:32px;">
        <p style="margin:0 0 12px;font-family:${MONO};font-size:11px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${C.fg4};">${esc(o.label)}</p>
        <h1 style="margin:0 0 10px;font-family:${SANS};font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.02em;color:${C.fg};">${esc(o.title)}</h1>
        ${o.body}
      </td></tr>
      <tr><td style="padding:24px 4px 0;font-family:${SANS};font-size:12px;line-height:18px;color:${C.fg4};">
        Minti &middot; AI phone agents that answer and call for your business.<br>
        Sent to ${esc(o.to)}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

const p = (html: string, extra = "") => `<p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:24px;color:${C.fg2};${extra}">${html}</p>`;
const small = (html: string) => `<p style="margin:0;font-family:${SANS};font-size:13px;line-height:20px;color:${C.fg3};">${html}</p>`;

export function codeEmail(o: { code: string; to: string; appUrl: string }): Email {
  // The gap is padding, not a character: copying the code gives just the 6 digits (owner 2026-11-28).
  const spaced = `<span style="padding-right:0.4em;">${o.code.slice(0, 3)}</span>${o.code.slice(3)}`;
  const body = [
    p("Enter this code on the sign-in page to continue to Minti."),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td align="center" style="background:${C.subtle};border:1px solid ${C.line};border-radius:12px;padding:18px 12px;font-family:${MONO};font-size:34px;line-height:40px;font-weight:500;letter-spacing:0.18em;color:${C.fg};">${spaced}</td>
    </tr></table>`,
    small("It works for 10 minutes. If you didn&rsquo;t ask for it, you can ignore this email: nobody can sign in without it."),
  ].join("\n");
  return {
    subject: `${o.code} is your Minti sign-in code`,
    html: layout({ appUrl: o.appUrl, preheader: `${o.code} is your sign-in code. It works for 10 minutes.`, label: "Sign-in code", title: "Your code is ready", body, to: o.to }),
    text: `Your Minti sign-in code is ${o.code}.\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

export function inviteEmail(o: { to: string; workspace: string; inviter: string; appUrl: string }): Email {
  const url = `${o.appUrl.replace(/\/$/, "")}/sign-in`;
  const body = [
    p(`${esc(o.inviter)} added you to <strong style="color:${C.fg};font-weight:600;">${esc(o.workspace)}</strong> on Minti, to build and run its AI phone agents together.`),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${url}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Join ${esc(o.workspace)}</a></td>
    </tr></table>`,
    small(`Sign in with this email address (${esc(o.to)}) and you&rsquo;ll be in. No password needed.`),
  ].join("\n");
  return {
    subject: `${o.inviter} invited you to ${o.workspace} on Minti`,
    html: layout({ appUrl: o.appUrl, preheader: `Join ${o.workspace} on Minti.`, label: "Invitation", title: `Join ${o.workspace}`, body, to: o.to }),
    text: `${o.inviter} invited you to ${o.workspace} on Minti.\n\nSign in with this email address to join: ${url}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/**
 * The month's call minutes (owner 2026-12-02): "low" at 80% used, "out" when used up (phone calls and campaigns
 * wait for the renewal; there are no top-ups). `renews` is already written for people ("Saturday 2 January").
 */
export function minutesEmail(o: { to: string; workspace: string; level: "low" | "out"; usedMin: number; includedMin: number; renews: string; appUrl: string }): Email {
  const url = `${o.appUrl.replace(/\/$/, "")}/settings/billing`;
  const left = Math.max(0, o.includedMin - o.usedMin);
  const low = o.level === "low";
  // The words once; `ws` and `x` dress them for HTML (bold, escaped) or leave them plain for the text version.
  const say = (ws: string, x: (s: string) => string) =>
    low
      ? [
          `${ws} has used ${o.usedMin} of its ${o.includedMin} call minutes this month: ${left} left.`,
          `When they're used up, phone calls and campaigns wait until ${x(o.renews)}, when your plan renews with ${o.includedMin} new minutes. A call already going always finishes.`,
        ]
      : [
          `${ws} has used all ${o.includedMin} call minutes for this month.`,
          `Phone calls and campaigns are waiting until ${x(o.renews)}, when your plan renews. Campaigns carry on by themselves then. Trying agents in the browser still works.`,
        ];
  const lines = say(`<strong style="color:${C.fg};font-weight:600;">${esc(o.workspace)}</strong>`, esc);
  const body = [
    ...lines.map((l) => p(l.replace("they're", "they&rsquo;re"))),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${url}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Open Billing</a></td>
    </tr></table>`,
    small("Minutes count phone-call talk time, from when they pick up."),
  ].join("\n");
  return {
    subject: low ? `${o.workspace}: ${left} call minutes left this month` : `${o.workspace}: this month's call minutes are used up`,
    html: layout({ appUrl: o.appUrl, preheader: low ? `${o.usedMin} of ${o.includedMin} minutes used. They renew on ${o.renews}.` : `Calls wait until ${o.renews}.`, label: "Call minutes", title: low ? "Your minutes are running low" : "Your minutes are used up", body, to: o.to }),
    text: `${say(o.workspace, (s) => s).join("\n\n")}\n\nBilling: ${url}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/**
 * Someone asked to be called back on a call no campaign made (an inbound call, a test call from Preview is left
 * out): the agent told them the team will call (review 2026-12-02: they were promised a call nobody made).
 */
export function callBackEmail(o: { to: string; workspace: string; agent: string; who: string; number: string | null; when: string | null; summary: string; appUrl: string }): Email {
  const url = `${o.appUrl.replace(/\/$/, "")}/calls`;
  const when = o.when ? `around ${o.when}` : "(they didn't say when)";
  const lines = [
    `${o.who} spoke with ${o.agent} and asked to be called back ${when}.`,
    o.number ? `Their number: ${o.number}` : "Their number was hidden.",
    o.summary ? `What happened: ${o.summary}` : "",
  ].filter(Boolean);
  const body = [
    ...lines.map((l) => p(esc(l))),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${url}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Open Calls</a></td>
    </tr></table>`,
    small(`${esc(o.agent)} told them the team will call back. Minti doesn&rsquo;t call back by itself outside a campaign.`),
  ].join("\n");
  return {
    subject: `${o.workspace}: ${o.who} asked to be called back`,
    html: layout({ appUrl: o.appUrl, preheader: `${o.who} asked to be called back ${when}.`, label: "Call back", title: "Please call them back", body, to: o.to }),
    text: `${lines.join("\n\n")}\n\nCalls: ${url}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/**
 * A caller left a message (or a request the agent couldn't settle): who, their number, what it's about, what it noted
 * (owner 2026-12-25). `emergency`: someone in danger, told to ring for help; nothing was asked of them.
 */
export function leftMessageEmail(o: { to: string; workspace: string; agent: string; who: string; number: string | null; summary: string; answers: { label: string; value: string }[]; emergency?: boolean; callUrl: string; appUrl: string }): Email {
  const lines = [o.emergency ? `${o.who} rang and may be in danger. ${o.agent} told them to call the emergency services, so not all their details were taken.` : `${o.who} rang and left a message with ${o.agent}.`, o.number ? `Their number: ${o.number}` : "Their number was hidden.", o.summary].filter(Boolean);
  const body = [
    ...lines.map((l) => p(esc(l))),
    o.answers.length ? heading("What they said") + table(o.answers.map((a) => [a.label, a.value])) : "",
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${esc(o.callUrl)}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Open the call</a></td>
    </tr></table>`,
    small(`${o.emergency ? "" : `${esc(o.agent)} may have told them you&rsquo;ll get back to them. `}Change who gets these emails in Settings &rarr; Notifications.`),
  ].join("\n");
  return {
    subject: `${o.workspace}: ${o.emergency ? "emergency call" : "message"} from ${o.who}`,
    html: layout({ appUrl: o.appUrl, preheader: o.summary || lines[0], label: o.emergency ? "Emergency" : "Message", title: o.emergency ? "Please check on this caller" : `Message from ${o.who}`, body, to: o.to }),
    text: `${[...lines, ...o.answers.map((a) => `${a.label}: ${a.value}`)].join("\n\n")}\n\nThe call: ${o.callUrl}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/** A member wants to go live, but only owners and admins can pay (owner 2026-12-03: free plan). */
export function upgradeAskEmail(o: { to: string; workspace: string; by: string; what: string; appUrl: string }): Email {
  const url = `${o.appUrl.replace(/\/$/, "")}/settings/billing`;
  const line = `${o.by} would like to ${o.what} in ${o.workspace}. That needs the Minti plan, and only owners and admins can start it.`;
  const body = [
    p(esc(line)),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${url}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">See the plan</a></td>
    </tr></table>`,
    small("The plan comes with a phone number and call minutes; everything built on the free plan carries over."),
  ].join("\n");
  return {
    subject: `${o.workspace}: ${o.by} would like to go live`,
    html: layout({ appUrl: o.appUrl, preheader: line, label: "Upgrade", title: "Ready to go live", body, to: o.to }),
    text: `${line}\n\nThe plan: ${url}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/** A number the team set up by hand (countries that need documents) is in the workspace. */
export function numberReadyEmail(o: { to: string; workspace: string; display: string; country: string; appUrl: string }): Email {
  const url = `${o.appUrl.replace(/\/$/, "")}/numbers`;
  const body = [
    p(`Your ${esc(o.country)} number for <strong style="color:${C.fg};font-weight:600;">${esc(o.workspace)}</strong> is ready:`),
    `<p style="margin:0 0 20px;font-family:${MONO};font-size:22px;line-height:30px;font-weight:600;color:${C.fg};">${esc(o.display)}</p>`,
    p("Give it to an agent and calls to it reach that agent. It also makes that agent&rsquo;s calls."),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${url}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Open Numbers</a></td>
    </tr></table>`,
  ].join("\n");
  return {
    subject: `Your ${o.country} number is ready`,
    html: layout({ appUrl: o.appUrl, preheader: `${o.display} is in ${o.workspace}.`, label: "Phone number", title: "Your number is ready", body, to: o.to }),
    text: `Your ${o.country} number for ${o.workspace} is ready: ${o.display}\n\nGive it to an agent and calls to it reach that agent: ${url}\n\nMinti · AI phone agents that answer and call for your business.`,
  };
}

/**
 * The summary after a call (owner 2026-12-11, AppSumo build step 4): what happened first (a call-back asked
 * for, put through to someone), then the summary, the details and the answers the agent collected.
 */
export function callSummaryEmail(o: {
  to: string;
  workspace: string;
  agent: string;
  who: string;
  number: string | null;
  direction: "inbound" | "outbound";
  when: string;
  duration: string;
  outcome: string;
  summary: string;
  notes: string[];
  answers: { label: string; value: string }[];
  callUrl: string;
  appUrl: string;
  sample?: boolean;
}): Email {
  const title = o.direction === "inbound" ? `${o.who} called ${o.agent}` : `${o.agent} spoke with ${o.who}`;
  const rows: [string, string][] = [
    ["When", o.when],
    ["Length", o.duration],
    ["Number", o.number ?? "Hidden"],
    ["Outcome", o.outcome || "No outcome"],
  ];
  const body = [
    ...o.notes.map((n) => p(esc(n), `font-weight:600;color:${C.fg};`)),
    p(esc(o.summary || "No summary for this call.")),
    table(rows),
    o.answers.length ? heading("What they said") + table(o.answers.map((a) => [a.label, a.value])) : "",
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr>
      <td style="background:${C.fg};border-radius:10px;"><a href="${o.callUrl}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;line-height:20px;font-weight:500;color:#ffffff;text-decoration:none;">Open the call</a></td>
    </tr></table>`,
    small(o.sample ? "This is a sample, sent from Settings → Notifications." : "Change which calls send an email, and who gets them, in Settings → Notifications."),
  ].join("\n");
  const text = [
    ...o.notes,
    o.summary || "No summary for this call.",
    rows.map(([k, v]) => `${k}: ${v}`).join("\n"),
    o.answers.length ? `What they said:\n${o.answers.map((a) => `${a.label}: ${a.value}`).join("\n")}` : "",
    `Open the call: ${o.callUrl}`,
    "Minti · AI phone agents that answer and call for your business.",
  ].filter(Boolean);
  return {
    subject: `${o.sample ? "[Sample] " : ""}${o.workspace}: ${title}${o.outcome ? ` · ${o.outcome}` : ""}`,
    html: layout({ appUrl: o.appUrl, preheader: o.notes[0] ?? o.summary ?? title, label: o.sample ? "Sample call summary" : "Call summary", title, body, to: o.to }),
    text: text.join("\n\n"),
  };
}

/**
 * A business's own email to someone it spoke with on a call (texts and emails to callers, owner 2026-12-11). The
 * business's name on top, the owner's words below (paragraphs kept, web addresses made links), and no Minti
 * branding: the reader is the business's customer. Replies go to the business (set by the mailer).
 */
export function callerMessageEmail(o: { business: string; subject: string; body: string; to: string }): Email {
  const linked = (line: string) => esc(line).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)'"]/g, (u) => `<a href="${u}" style="color:${C.fg};text-decoration:underline;">${u}</a>`);
  const paras = o.body
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:24px;color:${C.fg2};">${para.split("\n").map(linked).join("<br>")}</p>`)
    .join("\n");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(o.subject)}</title></head>
<body style="margin:0;padding:0;background:${C.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
  <tr><td align="center" style="padding:40px 16px;">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px;">
      <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:32px;">
        <p style="margin:0 0 20px;font-family:${SANS};font-size:17px;line-height:24px;font-weight:600;color:${C.fg};">${esc(o.business)}</p>
        ${paras}
      </td></tr>
      <tr><td style="padding:20px 4px 0;font-family:${SANS};font-size:12px;line-height:18px;color:${C.fg4};">
        Sent by ${esc(o.business)} after your call with them. Reply to this email to reach them.
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  return { subject: o.subject, html, text: `${o.body}\n\n-- \nSent by ${o.business} after your call with them. Reply to this email to reach them.` };
}
