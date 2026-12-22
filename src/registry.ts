import type { Dns } from "./dns.ts";
import { limiter } from "./dns.ts";
import { normaliseHost } from "./names.ts";
import type { Registration } from "./types.ts";
import { EXTRA_SERVERS } from "./servers.ts";

const BOOTSTRAP = "https://data.iana.org/rdap/dns.json";
const DAY = 86_400_000;
/** How long after a renewal date a registrar may still take the domain away. */
export const RENEWAL_WINDOW_DAYS = 60;

export interface Reply {
  status: number;
  retryAfter?: number;
  body?: unknown;
}
/** Swapped for a fake in the tests. Rejects when the server cannot be reached. */
export type FetchJson = (url: string) => Promise<Reply>;

export function httpClient(userAgent: string): FetchJson {
  return async (url) => {
    const response = await fetch(url, {
      headers: { accept: "application/rdap+json, application/json", "user-agent": userAgent },
      signal: AbortSignal.timeout(12_000),
    });
    const wait = Number(response.headers.get("retry-after"));
    const reply: Reply = { status: response.status };
    if (Number.isFinite(wait) && wait > 0) reply.retryAfter = wait;
    if (response.ok) reply.body = await response.json();
    else await response.body?.cancel();
    return reply;
  };
}

interface RdapDomain {
  statuses: string[];
  nameservers: string[];
  events: Map<string, Date>;
  registrar?: string;
  registrarUrl?: string;
}

type Lookup = { result: "found"; data: RdapDomain } | { result: "missing" } | { result: "failed"; note: string };

export interface RegistryOptions {
  dns: Dns;
  fetchJson: FetchJson;
  now: Date;
  /** Replaced in the tests, so that they do not wait. */
  sleep?: (ms: number) => Promise<void>;
}

/** Finds out who holds a domain, until when, and whether it is on its way out. */
export class Registry {
  readonly #options: RegistryOptions;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #gates = new Map<string, ReturnType<typeof limiter>>();
  #servers: Promise<Map<string, string>> | undefined;

  constructor(options: RegistryOptions) {
    this.#options = options;
    this.#sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  async look(domain: string): Promise<Registration> {
    const [answer, server] = await Promise.all([this.#options.dns.ns(domain), this.#serverFor(domain)]);
    const resolves = answer.status === "error" ? null : answer.status !== "nxdomain";
    const base = { domain, statuses: [], nameservers: [], resolves } satisfies Partial<Registration>;

    if (!server) {
      if (resolves === null) {
        return { ...base, state: "unknown", fromRegistry: false, note: "DNS did not answer, and its registry publishes no open data." };
      }
      return { ...base, state: resolves ? "registered" : "unregistered", fromRegistry: false };
    }

    const lookup = await this.#query(`${server}domain/${domain}`);
    if (lookup.result === "failed") return { ...base, state: "unknown", fromRegistry: false, note: lookup.note };
    if (lookup.result === "missing") {
      // Two sources must agree before we tell anyone that a domain is gone.
      if (resolves === false) return { ...base, state: "unregistered", fromRegistry: true };
      // Some endings, such as .ac.uk, are run apart from the registry. DNS is all there is for them.
      if (resolves) return { ...base, state: "registered", fromRegistry: false };
      return { ...base, state: "unknown", fromRegistry: true, note: "The registry has no entry for it, and DNS did not answer." };
    }
    return this.#describe(domain, resolves, lookup.data);
  }

  async #describe(domain: string, resolves: boolean | null, data: RdapDomain): Promise<Registration> {
    const registration: Registration = {
      domain,
      state: "registered",
      fromRegistry: true,
      statuses: data.statuses,
      nameservers: data.nameservers,
      resolves,
    };
    const registered = data.events.get("reregistration") ?? data.events.get("registration");
    const expires = data.events.get("expiration");
    if (registered) registration.registered = registered;
    if (expires) registration.expires = expires;
    if (data.registrar) registration.registrar = data.registrar;

    // Registries such as .com add a year on the renewal date, before anyone has paid.
    // For some weeks only the registrar knows whether the domain was really renewed.
    const onHold = data.statuses.some((status) => status.endsWith("hold"));
    if (data.registrarUrl && expires && (onHold || inRenewalWindow(expires, this.#options.now))) {
      const reply = await this.#query(data.registrarUrl);
      const paid =
        reply.result === "found"
          ? (reply.data.events.get("registrar expiration") ?? reply.data.events.get("expiration"))
          : undefined;
      if (paid && reply.result === "found") {
        registration.paidUntil = paid;
        const asOf = reply.data.events.get("last update of rdap database");
        if (asOf) registration.paidAsOf = asOf;
      } else {
        registration.registrarSilent = true;
      }
    }
    return registration;
  }

  async #serverFor(domain: string): Promise<string | undefined> {
    this.#servers ??= this.#loadServers();
    const tld = domain.slice(domain.lastIndexOf(".") + 1);
    return (await this.#servers).get(tld);
  }

  async #loadServers(): Promise<Map<string, string>> {
    const servers = new Map(Object.entries(EXTRA_SERVERS));
    const reply = await this.#request(BOOTSTRAP);
    if (typeof reply === "string") throw new Error(`The list of domain registries could not be read. ${reply}`);
    const services = (reply.body as { services?: [string[], string[]][] } | undefined)?.services;
    if (!Array.isArray(services)) throw new Error("The list of domain registries has an unknown format.");
    for (const [tlds, urls] of services) {
      const url = urls.find((candidate) => candidate.startsWith("https://"));
      if (url) for (const tld of tlds) servers.set(tld.toLowerCase(), url.endsWith("/") ? url : `${url}/`);
    }
    return servers;
  }

  async #query(url: string): Promise<Lookup> {
    const reply = await this.#request(url);
    if (typeof reply === "string") return { result: "failed", note: reply };
    if (reply.status === 404) return { result: "missing" };
    const data = readRdap(reply.body);
    return data ? { result: "found", data } : { result: "failed", note: "Its registry sent an answer that could not be read." };
  }

  /** Returns the reply, or a sentence that says what went wrong. */
  async #request(url: string): Promise<Reply | string> {
    let host: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return "The registry address is not secure.";
      host = parsed.host;
    } catch {
      return "The registry address is not valid.";
    }
    let gate = this.#gates.get(host);
    if (!gate) this.#gates.set(host, (gate = limiter(3)));
    return gate(async () => {
      let problem = "";
      for (let tries = 0; tries < 3; tries++) {
        let wait = 1000 * 2 ** tries;
        try {
          const reply = await this.#options.fetchJson(url);
          if (reply.status === 200 || reply.status === 404) return reply;
          problem = reply.status === 429 ? `${host} is limiting requests.` : `${host} answered with error ${reply.status}.`;
          if (reply.status !== 429 && reply.status < 500) return problem;
          if (reply.retryAfter) wait = Math.min(reply.retryAfter, 20) * 1000;
        } catch {
          problem = `${host} could not be reached.`;
        }
        if (tries < 2) await this.#sleep(wait);
      }
      return problem;
    });
  }
}

/** True when the yearly renewal date passed recently, so the shown date may not be paid for yet. */
export function inRenewalWindow(expires: Date, now: Date): boolean {
  if (expires <= now) return false;
  const last = new Date(expires);
  while (last > now) last.setUTCFullYear(last.getUTCFullYear() - 1);
  return (now.getTime() - last.getTime()) / DAY <= RENEWAL_WINDOW_DAYS;
}

function readRdap(body: unknown): RdapDomain | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = body as Record<string, unknown>;
  if (raw["objectClassName"] !== undefined && raw["objectClassName"] !== "domain") return null;
  const events = new Map<string, Date>();
  for (const event of list(raw["events"])) {
    const date = new Date(String(event["eventDate"] ?? ""));
    if (typeof event["eventAction"] === "string" && !Number.isNaN(date.getTime())) {
      events.set(event["eventAction"].toLowerCase(), date);
    }
  }
  const statuses = (Array.isArray(raw["status"]) ? raw["status"] : [])
    .filter((status) => typeof status === "string")
    // Some servers write `redemptionPeriod`, the standard says `redemption period`.
    .map((status: string) => status.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
  if (!events.size && !statuses.length) return null;

  const data: RdapDomain = {
    statuses,
    events,
    nameservers: list(raw["nameservers"]).flatMap((ns) => normaliseHost(String(ns["ldhName"] ?? "")) ?? []),
  };
  const registrar = list(raw["entities"]).find((entity) => {
    const roles = entity["roles"];
    return Array.isArray(roles) && roles.includes("registrar");
  });
  const name = registrar && fullName(registrar["vcardArray"]);
  if (name) data.registrar = name;
  const link = list(raw["links"]).find(
    (l) => l["rel"] === "related" && typeof l["href"] === "string" && /\/domain\/[^/]+$/i.test(l["href"]),
  );
  if (link) data.registrarUrl = link["href"] as string;
  return data;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "object" && item !== null) : [];
}

function fullName(vcard: unknown): string | undefined {
  if (!Array.isArray(vcard) || !Array.isArray(vcard[1])) return undefined;
  const entry = vcard[1].find((field: unknown) => Array.isArray(field) && field[0] === "fn");
  const value: unknown = entry?.[3];
  // The text comes from a third party, so keep only what a company name needs.
  return typeof value === "string" ? value.replace(/[^\p{L}\p{N} .,&'()-]/gu, "").trim().slice(0, 80) || undefined : undefined;
}
