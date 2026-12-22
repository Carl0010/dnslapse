import { atLeast } from "./check.ts";
import { toMarkdown } from "./report.ts";
import type { Finding, Level, Report } from "./types.ts";

export const LABEL = "dnslapse";
const MARKER = "<!-- dnslapse:report -->";
const IDS = /<!-- dnslapse:ids ([^>]*) -->/;

export interface Issue {
  number: number;
  body: string;
}

/** The few GitHub calls that are needed, so that the tests can stand in for them. */
export interface GitHub {
  isPublic(): Promise<boolean>;
  /** Open issues that may be ours. */
  openIssues(): Promise<Issue[]>;
  create(title: string, body: string): Promise<number>;
  update(number: number, title: string, body: string): Promise<void>;
  comment(number: number, body: string): Promise<void>;
  close(number: number): Promise<void>;
}

export type Outcome = { action: "none" | "created" | "updated" | "kept" | "closed"; issue?: number };

/** Keeps exactly one open issue in step with the report. */
export async function syncIssue(report: Report, level: Level, github: GitHub): Promise<Outcome> {
  const alerts = atLeast(report.findings, level);
  const ours = (await github.openIssues())
    .filter((issue) => issue.body.includes(MARKER))
    .sort((a, b) => a.number - b.number);
  const [existing, ...extras] = ours;
  // GitHub lists a new issue only after some seconds, so two quick runs can open one each.
  for (const extra of extras) {
    await github.comment(extra.number, `Duplicate of #${existing!.number}. Closing.`);
    await github.close(extra.number);
  }

  if (!alerts.length) {
    if (!existing) return { action: "none" };
    const unsure = stillUnsure(report, idsIn(existing.body));
    // Silence from a server is not good news. Close only when everything was really checked.
    if (unsure) return { action: "kept", issue: existing.number };
    await github.comment(existing.number, "Everything that was reported here is resolved. Closing.");
    await github.close(existing.number);
    return { action: "closed", issue: existing.number };
  }

  const title = titleFor(alerts);
  const ids = alerts.map((finding) => finding.id).sort();
  const body = `${MARKER}\n<!-- dnslapse:ids ${ids.join(" ")} -->\n${toMarkdown(report)}\n---\nThis issue updates itself on every run and closes once the problems are gone. To accept a domain, add it to \`ignore\` in the workflow.\n`;
  if (!existing) return { action: "created", issue: await github.create(title, body) };

  const before = idsIn(existing.body);
  await github.update(existing.number, title, body);
  // Editing an issue notifies nobody, so new problems also get a comment.
  const fresh = alerts.filter((finding) => !before.includes(finding.id));
  if (fresh.length) {
    const lines = fresh.map((finding) => `- \`${finding.domain}\` (${finding.level}): ${finding.title}.`);
    await github.comment(existing.number, `New since the last run:\n\n${lines.join("\n")}\n\nThe full report is at the top of this issue.`);
  }
  return { action: "updated", issue: existing.number };
}

function idsIn(body: string): string[] {
  return IDS.exec(body)?.[1]?.split(" ").filter(Boolean) ?? [];
}

function stillUnsure(report: Report, ids: string[]): boolean {
  if (report.problems.length) return true;
  const reported = new Set(ids.map((id) => id.slice(0, id.lastIndexOf(":"))));
  return report.findings.some((f) => (f.kind === "unchecked" || f.kind === "unconfirmed") && reported.has(f.domain));
}

function titleFor(alerts: Finding[]): string {
  const [first] = alerts;
  const more = alerts.length - 1;
  return `Domain at risk: ${first!.domain}${more ? ` and ${more} more` : ""}`;
}
