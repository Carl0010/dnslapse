import { probablyMeant } from "./lookalike.ts";
import { inRenewalWindow } from "./registry.ts";
import type { Finding, FindingKind, Level, Reference, Registration, Role } from "./types.ts";

const DAY = 86_400_000;
/** Your own domains: early enough to renew calmly. */
const OWN_EXPIRY_DAYS = 30;
/** Other people's domains: nearly all of these are renewed, so it is only a notice. */
const OTHER_EXPIRY_DAYS = 14;
/** Registrars often publish a renewal a day or two late. */
const LATE_DAYS = 3;
const NEW_OWNER_DAYS = 90;

/** Name servers that registrars switch to when a domain has not been paid for or is suspended. */
const PARKED = /expie?red|expiration|pendingrenewal|renewyourname|nameonhold|suspended-domain|failed-whois/;

const HARM: Record<Role, string> = {
  spf: "send email that passes your sender check",
  "dmarc-reports": "receive your DMARC reports, which list the systems that send your email",
  "tls-reports": "receive the reports about your email delivery",
  "mail-server": "receive your email",
  nameserver: "answer DNS for you, and so redirect your website and email",
  alias: "show their own content on your web address",
  dkim: "sign email in your name",
};

export interface Subject {
  registration: Registration;
  references: Reference[];
  owned: boolean;
  /** Your own domains, used to spot misspellings. */
  own: string[];
  now: Date;
}

/** Decides whether a domain deserves an alert. Returns null when all is well. */
export function assess(subject: Subject): Finding | null {
  const { registration: r, references, owned, now } = subject;

  const finding = (level: Level, kind: FindingKind, title: string, why: string, fix: string): Finding => ({
    id: `${r.domain}:${level}`,
    level, kind, domain: r.domain, owned, title, why, fix, references,
  });
  const harm = owned
    ? "Whoever gets it next controls your website and email."
    : `Whoever gets it next could ${joinWords(rolesOf(references).map((role) => HARM[role]))}.`;
  const change = owned ? "" : changeAdvice(references);
  const save = owned
    ? `Renew it now${r.registrar ? ` at ${r.registrar}` : ""}.`
    : `Tell whoever runs ${r.domain}, because they may still be able to renew it. ${change}`;

  if (r.state === "unregistered") {
    const suggestion = owned ? undefined : probablyMeant(r.domain, subject.own);
    const typo = suggestion ? ` It looks like a misspelling of ${suggestion}.` : "";
    const result = r.fromRegistry
      ? finding("critical", "unregistered", "Nobody has it registered",
          `The registry has no entry for it and DNS says it does not exist.${typo} ${harm}`,
          owned ? "Register it again now, if it is still free." : `${change} If that takes time, registering the domain yourself closes the gap.`)
      : finding("warning", "unregistered", "It looks unregistered",
          `DNS says it does not exist.${typo} Its registry publishes no open data, so confirm with a WHOIS search. ${harm}`,
          owned ? "Check it with your registrar now." : change);
    if (suggestion) result.suggestion = suggestion;
    return result;
  }

  if (r.state === "unknown") {
    return finding("notice", "unchecked", "It could not be checked", r.note ?? "No source answered.", "Run the check again later.");
  }

  const redemption = r.statuses.includes("redemption period") || r.statuses.includes("pending restore");
  if (r.statuses.includes("pending delete") && !redemption) {
    return finding("critical", "pending-delete", "It will be released within days",
      `The registry has marked it for deletion, so it can no longer be renewed. ${harm}`,
      owned ? "Call your registrar now, and be ready to register it again." : change);
  }
  if (redemption) {
    return finding("critical", "redemption", "It has expired and is about to be deleted",
      `The registry has it in the redemption period, the last weeks in which it can be saved. ${harm}`, save);
  }

  const signs: Array<{ kind: FindingKind; strong: boolean; text: string }> = [];
  const paid = r.paidUntil ?? r.expires;
  if (paid && paid <= now) {
    // Judge lateness by the day the answer was written, because registrars cache answers.
    const asOf = r.paidUntil && r.paidAsOf && r.paidAsOf < now ? r.paidAsOf : now;
    const late = Math.floor((asOf.getTime() - paid.getTime()) / DAY);
    const hidden = r.paidUntil && r.expires && r.expires > now ? ` The registry already shows ${date(r.expires)}, which is not proof of payment.` : "";
    const stale = (now.getTime() - asOf.getTime()) / DAY >= 2 ? ` That answer dates from ${date(asOf)}.` : "";
    signs.push({
      kind: "expired",
      strong: owned || late >= LATE_DAYS,
      text: `${r.paidUntil ? "Its registrar" : "Its registry"} says it was only paid until ${date(paid)}.${hidden}${stale}`,
    });
  }
  const hold = r.statuses.find((status) => status.endsWith("hold"));
  if (hold) {
    const by = hold.startsWith("client") ? "registrar" : "registry";
    signs.push({ kind: "hold", strong: true, text: `Its ${by} has put it on hold, so it no longer works.` });
  }
  const parked = r.nameservers.find((ns) => PARKED.test(ns));
  if (parked) {
    signs.push({ kind: "expired-nameservers", strong: true, text: `Its name server is now ${parked}, which registrars use for unpaid or suspended domains.` });
  }
  if (signs.length) {
    const strong = signs.some((sign) => sign.strong);
    return finding(strong ? "warning" : "notice", signs[0]!.kind,
      strong ? "It appears to be lapsing" : "It passed its renewal date in the last few days",
      `${signs.map((sign) => sign.text).join(" ")} ${strong ? harm : "Most owners renew around this date."}`,
      strong ? save : "Nothing to do yet. A later run will say if it is not renewed.");
  }

  const age = r.registered ? Math.floor((now.getTime() - r.registered.getTime()) / DAY) : Infinity;
  if (!owned && age >= 0 && age <= NEW_OWNER_DAYS) {
    return finding("warning", "new-owner", "It was registered very recently",
      `It was registered on ${date(r.registered!)}. If your record is older than that, the domain lapsed and somebody new holds it. They could already ${joinWords(rolesOf(references).map((role) => HARM[role]))}.`,
      `Check that you know who runs ${r.domain}. If you do, add it to the ignore list. If you do not, act now. ${change}`);
  }

  const left = paid ? Math.ceil((paid.getTime() - now.getTime()) / DAY) : Infinity;
  if (left <= (owned ? OWN_EXPIRY_DAYS : OTHER_EXPIRY_DAYS)) {
    const when = `It is paid until ${date(paid!)}, which is ${left === 1 ? "tomorrow" : `${left} days away`}.`;
    return owned
      ? finding("warning", "expiring", "Your domain expires soon", when, `Check that automatic renewal is on and the card is valid${r.registrar ? `, at ${r.registrar}` : ""}.`)
      : finding("notice", "expiring", "Its renewal date is close", `${when} Most owners renew on time.`, "Nothing to do yet. A later run will say if it is not renewed.");
  }
  if (r.resolves === false) {
    return finding("notice", "unreachable", "It is registered but does not work",
      "DNS has no entry for it, so your record leads nowhere.", owned ? "Check its name servers with your registrar." : change);
  }
  if (r.registrarSilent && r.expires && inRenewalWindow(r.expires, now)) {
    return finding("notice", "unconfirmed", "Its renewal could not be confirmed",
      `Its renewal date passed recently and the registry shows ${date(r.expires)}, but its registrar did not say whether that is paid.`,
      "Nothing to do yet. A later run will ask again.");
  }
  return null;
}

function rolesOf(references: Reference[]): Role[] {
  const order: Role[] = ["nameserver", "mail-server", "spf", "dkim", "alias", "dmarc-reports", "tls-reports"];
  const used = new Set(references.map((reference) => reference.role));
  return order.filter((role) => used.has(role));
}

function changeAdvice(references: Reference[]): string {
  const direct = references.some((reference) => reference.direct);
  const nested = references.some((reference) => !reference.direct);
  if (direct && nested) return "Remove it from your own records, and ask the vendor that also uses it to do the same.";
  if (direct) return "Remove it from your DNS records, or point them at a service that you still use.";
  return "It sits in a vendor's record, not in yours. Ask that vendor to remove it, or stop relying on their record.";
}

export function joinWords(words: string[]): string {
  if (words.length < 2) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

export function date(value: Date): string {
  return `${value.getUTCDate()} ${value.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${value.getUTCFullYear()}`;
}
