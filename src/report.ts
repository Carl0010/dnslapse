import { date } from "./assess.ts";
import type { Finding, Level, Reference, Report, Role } from "./types.ts";

const LABEL: Record<Role, string> = {
  spf: "email sender rules (SPF)",
  "dmarc-reports": "DMARC reports",
  "tls-reports": "email delivery reports",
  "mail-server": "incoming email",
  nameserver: "name servers",
  alias: "web address",
  dkim: "email signing (DKIM)",
};
const MAX_ROUTES = 5;

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function summary(report: Report): string {
  const outside = report.dependencies.filter((d) => !d.owned);
  const count = (level: Level) => report.findings.filter((f) => f.level === level).length;
  const parts = [
    count("critical") && `${count("critical")} critical`,
    count("warning") && plural(count("warning"), "warning"),
    count("notice") && plural(count("notice"), "notice"),
  ].filter(Boolean);
  return `Checked ${plural(report.names.length, "name")} and ${plural(outside.length, "outside domain")} behind ${report.names.length === 1 ? "it" : "them"}: ${parts.length ? parts.join(", ") : "nothing is lapsing"}.`;
}

function footnotes(report: Report): string[] {
  const notes: string[] = [];
  const dnsOnly = report.dependencies.filter((d) => !d.registration.fromRegistry && d.registration.state === "registered").length;
  if (dnsOnly) notes.push(`${plural(dnsOnly, "domain")} could only be checked through DNS, because no registry data is published for ${dnsOnly === 1 ? "it" : "them"}. A lapse there shows up once the domain is gone, not before.`);
  if (report.ignored.length) notes.push(`Ignored as you asked: ${report.ignored.join(", ")}.`);
  return notes;
}

/** Vendors reuse the same record, so show each route once and cap the list. */
function routes(references: Reference[]): { lines: Array<{ label: string; path: string }>; more: number } {
  const all = [...references].sort((a, b) => a.path.length - b.path.length);
  const lines = all.slice(0, MAX_ROUTES).map((r) => ({ label: `${r.owner}, ${LABEL[r.role]}`, path: r.path.join(", then ") }));
  return { lines, more: all.length - lines.length };
}

export function toText(report: Report, options: { color?: boolean; all?: boolean; width?: number } = {}): string {
  const paint = (code: string, text: string) => (options.color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const tone: Record<Level, string> = { critical: "1;31", warning: "1;33", notice: "1;36" };
  const width = Math.max(50, Math.min(options.width ?? 100, 110));
  const para = (text: string, indent = "  ") => wrap(text, width, indent);
  const out = [summary(report), ""];

  for (const finding of report.findings) {
    out.push(`${paint(tone[finding.level], finding.level.toUpperCase())}  ${paint("1", finding.domain)}`);
    out.push(para(`${finding.title}. ${finding.why}`));
    const { lines, more } = routes(finding.references);
    if (lines.length) out.push("  Used by:");
    for (const line of lines) out.push(para(`${line.label}: ${line.path}`, "    "));
    if (more > 0) out.push(`    and ${more} more`);
    out.push(para(`What to do: ${finding.fix}`), "");
  }
  if (options.all) {
    out.push("All domains:");
    for (const { registration: r, references, owned } of report.dependencies) {
      const until = r.paidUntil ?? r.expires;
      const state = r.state === "registered" ? (until ? `until ${date(until)}` : "registered, no date published") : r.state;
      const roles = [...new Set(references.map((x) => LABEL[x.role]))].join(", ");
      out.push(`  ${r.domain}  ${state}  ${owned ? "yours" : roles}`);
    }
    out.push("");
  }
  if (report.problems.length) {
    out.push(paint("1;33", "This check is incomplete:"));
    for (const problem of report.problems) out.push(para(`${problem.name}: ${problem.message}`));
    out.push("");
  }
  for (const note of footnotes(report)) out.push(wrap(note, width, ""));
  return `${out.join("\n").trimEnd()}\n`;
}

function wrap(text: string, width: number, indent: string): string {
  const lines: string[] = [];
  let line = indent;
  for (const word of text.split(" ")) {
    if (line.length + word.length + 1 > width && line.trim()) {
      lines.push(line.trimEnd());
      line = indent;
    }
    line += line === indent ? word : ` ${word}`;
  }
  return [...lines, line].join("\n");
}

const MARK: Record<Level, string> = { critical: "🔴 Critical", warning: "🟠 Warning", notice: "🔵 Notice" };

export function toMarkdown(report: Report): string {
  const out = [summary(report), ""];
  for (const finding of report.findings) out.push(...findingMarkdown(finding), "");
  if (report.problems.length) {
    out.push("### This check is incomplete", "");
    for (const problem of report.problems) out.push(`- ${code(problem.name)}: ${escape(problem.message)}`);
    out.push("");
  }
  for (const note of footnotes(report)) out.push(`_${escape(note)}_`, "");
  return `${out.join("\n").trimEnd()}\n`;
}

function findingMarkdown(finding: Finding): string[] {
  const { lines, more } = routes(finding.references);
  return [
    `### ${MARK[finding.level]}: ${code(finding.domain)}`,
    "",
    `**${finding.title}.** ${escape(finding.why)}`,
    "",
    `**What to do:** ${escape(finding.fix)}`,
    ...(lines.length ? ["", "**Used by:**", ""] : []),
    ...lines.map((line) => `- ${escape(line.label)}: ${code(line.path)}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ];
}

/** Record contents come from other people's DNS, so they must stay plain text in an issue. */
function code(text: string): string {
  return `\`${text.replace(/[`\r\n]/g, " ")}\``;
}
function escape(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>|~#!@]/g, (c) => `&#${c.charCodeAt(0)};`);
}
