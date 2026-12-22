import type { Dns } from "./dns.ts";
import { normaliseHost, registrableDomain } from "./names.ts";
import { parseReportHosts, parseSpf } from "./records.ts";
import type { Problem, Reference, Role } from "./types.ts";

/** Names that often point at a vendor and are easy to forget. */
export const COMMON_HOSTS = ["www", "autodiscover", "mta-sts", "_mta-sts"];
/** DKIM names that mail vendors ask people to create. */
export const COMMON_SELECTORS = [
  "default", "google", "k1", "k2", "k3", "s1", "s2", "selector1", "selector2",
  "mail", "smtp", "dkim", "em", "mandrill", "mxvault", "zoho", "fm1", "fm2", "fm3", "pm", "cm", "sig1",
];

const MAX_HOPS = 10;
const MAX_SPF_RECORDS = 60;

export interface Discovery {
  references: Reference[];
  problems: Problem[];
}

/** Reads the public DNS of one name and lists every outside domain that it relies on. */
export async function discover(name: string, dns: Dns, options: { guessHosts?: boolean } = {}): Promise<Discovery> {
  const references: Reference[] = [];
  const problems: Problem[] = [];
  const own = registrableDomain(name);

  /** `source` is the name that holds the record, which tells us who is able to change it. */
  const add = (owner: string, role: Role, source: string, host: string, path: string[]) => {
    const domain = registrableDomain(host);
    if (!domain || domain === own) return;
    references.push({ owner, role, host, domain, path, direct: registrableDomain(source) === own });
  };
  const failed = (what: string, code: string) =>
    problems.push({ name, message: `${what} could not be read (${code})` });

  /** Follows aliases from `start`, noting every outside domain on the way. */
  const followAlias = async (owner: string, role: Role, start: string, path: string[], quiet = false) => {
    let host = start;
    let trail = path;
    const end = () => ({ host, trail });
    const seen = new Set([start]);
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const answer = await dns.cname(host);
      if (answer.status === "error" && !quiet) failed(`The alias at ${host}`, answer.code);
      if (answer.status !== "ok") return end();
      const next = normaliseHost(answer.records[0]!);
      if (!next || seen.has(next)) return end();
      seen.add(next);
      trail = [...trail, `${host} is an alias of ${next}`];
      add(owner, role, host, next, trail);
      host = next;
    }
    return end();
  };

  const readSpf = async () => {
    const visited = new Set<string>();
    const visit = async (host: string, path: string[]): Promise<void> => {
      if (visited.has(host) || visited.size >= MAX_SPF_RECORDS || path.length > MAX_HOPS) return;
      visited.add(host);
      const { host: source, trail } = await followAlias(name, "spf", host, path);
      const answer = await dns.txt(host);
      if (answer.status === "error") failed(`The SPF record at ${host}`, answer.code);
      if (answer.status !== "ok") return;
      const targets = answer.records.map(parseSpf).find((found) => found !== null) ?? [];
      await Promise.all(
        targets.map(async (target) => {
          const next = [...trail, `${source} has ${target.term}`];
          add(name, "spf", source, target.host, next);
          if (target.follow) await visit(target.host, next);
        }),
      );
    };
    await visit(name, []);
  };

  const readReports = async (host: string, role: Role, version: "DMARC1" | "TLSRPTv1", label: string) => {
    const { host: source, trail } = await followAlias(name, role, host, []);
    const answer = await dns.txt(host);
    if (answer.status === "error") failed(`The ${label} record`, answer.code);
    if (answer.status !== "ok") return;
    const hosts = answer.records.map((text) => parseReportHosts(text, version)).find((found) => found !== null) ?? [];
    for (const target of hosts) add(name, role, source, target, [...trail, `${source} sends reports to ${target}`]);
  };

  const readHosts = async (type: "mx" | "ns", role: Role, label: string) => {
    const answer = await dns[type](name);
    if (answer.status === "error") failed(`The ${label} list`, answer.code);
    if (answer.status !== "ok") return;
    await Promise.all(
      answer.records.map(async (record) => {
        const host = normaliseHost(record);
        if (!host) return;
        const path = [`${name} uses ${label} ${host}`];
        add(name, role, name, host, path);
        await followAlias(name, role, host, path, true);
      }),
    );
  };

  const guessed =
    options.guessHosts === false || name !== own
      ? []
      : [
          ...COMMON_HOSTS.map((host) => ({ host: `${host}.${name}`, role: "alias" as const })),
          ...COMMON_SELECTORS.map((s) => ({ host: `${s}._domainkey.${name}`, role: "dkim" as const })),
        ];

  await Promise.all([
    readSpf(),
    readReports(`_dmarc.${name}`, "dmarc-reports", "DMARC1", "DMARC"),
    readReports(`_smtp._tls.${name}`, "tls-reports", "TLSRPTv1", "TLS reporting"),
    readHosts("mx", "mail-server", "mail server"),
    readHosts("ns", "nameserver", "name server"),
    name === own ? undefined : followAlias(name, "alias", name, []),
    ...guessed.map(({ host, role }) => followAlias(host, role, host, [], true)),
  ]);

  return { references: dedupe(references), problems: dedupeProblems(problems) };
}

/** The same host can be reached twice. The shortest route is the one worth showing. */
function dedupe(references: Reference[]): Reference[] {
  const best = new Map<string, Reference>();
  for (const reference of references) {
    const key = `${reference.owner} ${reference.role} ${reference.host}`;
    const known = best.get(key);
    if (!known || reference.path.length < known.path.length) best.set(key, reference);
  }
  return [...best.values()].sort((a, b) =>
    `${a.owner} ${a.role} ${a.host}`.localeCompare(`${b.owner} ${b.role} ${b.host}`),
  );
}

function dedupeProblems(problems: Problem[]): Problem[] {
  return [...new Map(problems.map((p) => [`${p.name} ${p.message}`, p])).values()];
}
