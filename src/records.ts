import { normaliseHost } from "./names.ts";

export interface SpfTarget {
  /** The term as written, for example `include:_spf.example.net`. */
  term: string;
  host: string;
  /** Only `include` and `redirect` lead to another SPF record. */
  follow: boolean;
}

/** Hosts an SPF record relies on. Returns null when the text is not SPF. */
export function parseSpf(text: string): SpfTarget[] | null {
  if (!/^v=spf1(\s|$)/i.test(text)) return null;
  const targets: SpfTarget[] = [];
  let redirect: SpfTarget | null = null;
  for (const raw of text.trim().split(/\s+/).slice(1)) {
    const term = raw.replace(/^[+\-~?]/, "");
    // Receivers stop at `all`, and `all` also cancels `redirect`.
    if (/^all$/i.test(term)) return targets;
    const match = /^(include:|redirect=|a:|mx:|exists:)(.+)$/i.exec(term);
    if (!match) continue;
    const kind = match[1]!.toLowerCase();
    const macro = match[2]!.includes("%{");
    const host = literalHost(match[2]!.replace(/\/.*$/, ""));
    if (!host) continue;
    const target = { term, host, follow: !macro && (kind === "include:" || kind === "redirect=") };
    if (kind === "redirect=") redirect = target;
    else targets.push(target);
  }
  return redirect ? [...targets, redirect] : targets;
}

/** `%{i}._spf.example.net` relies on `_spf.example.net`, whatever the macro becomes. */
function literalHost(value: string): string | null {
  const end = value.lastIndexOf("}");
  if (end === -1) return normaliseHost(value);
  // Drop the label that the macro is part of: only whole labels are certain.
  const dot = value.indexOf(".", end);
  return dot === -1 ? null : normaliseHost(value.slice(dot + 1));
}

/** Hosts that receive reports, from a DMARC or TLS reporting record. */
export function parseReportHosts(text: string, version: "DMARC1" | "TLSRPTv1"): string[] | null {
  const tags = text.split(";").map((tag) => tag.trim());
  if (!new RegExp(`^v\\s*=\\s*${version}$`, "i").test(tags[0] ?? "")) return null;
  const hosts = new Set<string>();
  for (const tag of tags) {
    const match = /^(rua|ruf)\s*=\s*(.*)$/is.exec(tag);
    if (!match) continue;
    for (const uri of match[2]!.split(",")) {
      const host = uriHost(uri.trim());
      if (host) hosts.add(host);
    }
  }
  return [...hosts];
}

function uriHost(uri: string): string | null {
  const mail = /^mailto:(.+)$/i.exec(uri);
  if (mail) {
    const address = mail[1]!.replace(/\?.*$/, "").replace(/!\d+[kmgt]?$/i, "");
    const at = address.lastIndexOf("@");
    return at === -1 ? null : normaliseHost(address.slice(at + 1));
  }
  try {
    const url = new URL(uri);
    return url.protocol === "https:" ? normaliseHost(url.hostname) : null;
  } catch {
    return null;
  }
}
