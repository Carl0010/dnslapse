import type { Answer, Dns } from "../src/dns.ts";
import type { FetchJson, Reply } from "../src/registry.ts";
import type { GitHub, Issue } from "../src/issue.ts";

export const NOW = new Date("2026-12-22T12:00:00Z");
export const daysFromNow = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

type Zone = Record<string, Partial<Record<"txt" | "mx" | "ns" | "cname", string[] | "error">>>;

/** Answers from a small table. Names that are missing do not exist. */
export function fakeDns(zone: Zone): Dns {
  const ask = (type: "txt" | "mx" | "ns" | "cname") => async (name: string): Promise<Answer<string>> => {
    const entry = zone[name];
    if (!entry) return { status: "nxdomain" };
    const records = entry[type];
    if (records === "error") return { status: "error", code: "ESERVFAIL" };
    return records?.length ? { status: "ok", records } : { status: "nodata" };
  };
  return { txt: ask("txt"), mx: ask("mx"), ns: ask("ns"), cname: ask("cname") };
}

export interface FakeDomain {
  status?: string[];
  registered?: string;
  expires?: string;
  nameservers?: string[];
  registrarPaid?: string;
  registrarAsOf?: string;
}

/** A registry for .com and .net, plus a registrar that knows what was paid. */
export function fakeRegistry(domains: Record<string, FakeDomain>, overrides: Record<string, Reply | Error> = {}): FetchJson & { calls: string[] } {
  const calls: string[] = [];
  const fetchJson = async (url: string): Promise<Reply> => {
    calls.push(url);
    const override = overrides[url];
    if (override instanceof Error) throw override;
    if (override) return override;
    if (url === "https://data.iana.org/rdap/dns.json") {
      return { status: 200, body: { services: [[["com", "net"], ["https://registry.test/v1/"]]] } };
    }
    const name = url.slice(url.lastIndexOf("/") + 1).toLowerCase();
    const domain = domains[name];
    if (!domain) return { status: 404 };
    if (url.startsWith("https://registrar.test/")) {
      const events = [{ eventAction: "registrar expiration", eventDate: domain.registrarPaid }];
      if (domain.registrarAsOf) events.push({ eventAction: "last update of RDAP database", eventDate: domain.registrarAsOf });
      return domain.registrarPaid ? { status: 200, body: { objectClassName: "domain", status: ["active"], events } } : { status: 429 };
    }
    return {
      status: 200,
      body: {
        objectClassName: "domain",
        status: domain.status ?? ["client transfer prohibited"],
        nameservers: (domain.nameservers ?? ["ns1.host.net"]).map((ldhName) => ({ ldhName })),
        events: [
          { eventAction: "registration", eventDate: domain.registered ?? "2015-06-01T00:00:00Z" },
          { eventAction: "expiration", eventDate: domain.expires ?? "2027-06-01T00:00:00Z" },
        ],
        entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Example Registrar, Inc."]]] }],
        links: [{ rel: "related", href: `https://registrar.test/domain/${name.toUpperCase()}` }],
      },
    };
  };
  return Object.assign(fetchJson, { calls });
}

export function fakeGitHub(options: { public?: boolean; issues?: Issue[] } = {}) {
  const log: string[] = [];
  const issues = options.issues ?? [];
  const github: GitHub = {
    isPublic: async () => options.public ?? false,
    openIssues: async () => issues,
    create: async (title, body) => {
      log.push(`create ${title}`);
      issues.push({ number: 7, body });
      return 7;
    },
    update: async (number, title, body) => {
      log.push(`update ${title}`);
      issues.find((issue) => issue.number === number)!.body = body;
    },
    comment: async (_number, body) => void log.push(`comment ${body.split("\n")[0]}`),
    close: async (number) => {
      log.push("close");
      issues.splice(issues.findIndex((issue) => issue.number === number), 1);
    },
  };
  return { github, log, issues };
}
