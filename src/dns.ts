import { Resolver } from "node:dns/promises";

/** "No such name", "no such record" and "could not ask" mean different things, so they stay apart. */
export type Answer<T> =
  | { status: "ok"; records: T[] }
  | { status: "nodata" }
  | { status: "nxdomain" }
  | { status: "error"; code: string };

export interface Dns {
  txt(name: string): Promise<Answer<string>>;
  mx(name: string): Promise<Answer<string>>;
  ns(name: string): Promise<Answer<string>>;
  cname(name: string): Promise<Answer<string>>;
}

const RETRY = new Set(["ETIMEOUT", "ECONNREFUSED", "ESERVFAIL", "EREFUSED"]);

export class SystemDns implements Dns {
  readonly #resolver = new Resolver({ timeout: 3000, tries: 2 });
  readonly #cache = new Map<string, Promise<Answer<string>>>();
  readonly #gate = limiter(24);

  constructor(servers: string[] = []) {
    if (servers.length) this.#resolver.setServers(servers);
  }

  txt(name: string) {
    return this.#ask("TXT", name, async () => (await this.#resolver.resolveTxt(name)).map((parts) => parts.join("")));
  }
  mx(name: string) {
    return this.#ask("MX", name, async () => (await this.#resolver.resolveMx(name)).map((r) => r.exchange));
  }
  ns(name: string) {
    return this.#ask("NS", name, () => this.#resolver.resolveNs(name));
  }
  cname(name: string) {
    return this.#ask("CNAME", name, () => this.#resolver.resolveCname(name));
  }

  #ask(type: string, name: string, query: () => Promise<string[]>): Promise<Answer<string>> {
    const key = `${type} ${name}`;
    let answer = this.#cache.get(key);
    if (!answer) {
      answer = this.#gate(() => attempt(query));
      this.#cache.set(key, answer);
    }
    return answer;
  }
}

async function attempt(query: () => Promise<string[]>): Promise<Answer<string>> {
  for (let tries = 1; ; tries++) {
    try {
      const records = await query();
      return records.length ? { status: "ok", records } : { status: "nodata" };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
      if (code === "ENOTFOUND") return { status: "nxdomain" };
      if (code === "ENODATA") return { status: "nodata" };
      if (tries >= 2 || !RETRY.has(code)) return { status: "error", code };
      await new Promise((done) => setTimeout(done, 400));
    }
  }
}

/** Runs at most `max` tasks at once. */
export function limiter(max: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    else running++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
