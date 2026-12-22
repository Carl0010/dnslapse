import { assess } from "./assess.ts";
import { discover } from "./discover.ts";
import type { Dns } from "./dns.ts";
import { registrableDomain } from "./names.ts";
import { type FetchJson, Registry } from "./registry.ts";
import type { Finding, Level, Problem, Reference, Report } from "./types.ts";

export interface CheckOptions {
  names: string[];
  /** Outside domains that you have looked at and accept. */
  ignore?: string[];
  guessHosts?: boolean;
  dns: Dns;
  fetchJson: FetchJson;
  now?: Date;
  sleep?: (ms: number) => Promise<void>;
}

const RANK: Record<Level, number> = { critical: 0, warning: 1, notice: 2 };

export async function check(options: CheckOptions): Promise<Report> {
  const now = options.now ?? new Date();
  const ignore = new Set(options.ignore ?? []);
  const own = new Set(options.names.map((name) => registrableDomain(name)!));

  const discovered = await Promise.all(
    options.names.map((name) => discover(name, options.dns, { guessHosts: options.guessHosts ?? true })),
  );
  const problems: Problem[] = discovered.flatMap((d) => d.problems);

  const byDomain = new Map<string, Reference[]>([...own].map((domain) => [domain, []]));
  for (const reference of discovered.flatMap((d) => d.references)) {
    if (own.has(reference.domain)) continue;
    const known = byDomain.get(reference.domain);
    if (known) known.push(reference);
    else byDomain.set(reference.domain, [reference]);
  }

  const registry = new Registry({
    dns: options.dns,
    fetchJson: options.fetchJson,
    now,
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  const dependencies = await Promise.all(
    [...byDomain].map(async ([domain, references]) => ({
      registration: await registry.look(domain),
      references,
      owned: own.has(domain),
    })),
  );

  const findings: Finding[] = [];
  const ignored: string[] = [];
  for (const { registration, references, owned } of dependencies) {
    const finding = assess({ registration, references, owned, own: [...own], now });
    if (!finding) continue;
    if (ignore.has(finding.domain)) ignored.push(finding.domain);
    else findings.push(finding);
  }
  findings.sort((a, b) => RANK[a.level] - RANK[b.level] || a.domain.localeCompare(b.domain));

  return {
    schemaVersion: 1,
    checkedAt: now.toISOString(),
    names: options.names,
    dependencies: dependencies.sort((a, b) => a.registration.domain.localeCompare(b.registration.domain)),
    findings,
    ignored: ignored.sort(),
    problems,
  };
}

export function atLeast(findings: Finding[], level: Level): Finding[] {
  return findings.filter((finding) => RANK[finding.level] <= RANK[level]);
}
