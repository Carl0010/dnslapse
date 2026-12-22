import { domainToASCII } from "node:url";
import { getDomain } from "tldts";

const HOST = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Turns any spelling of a host into lower-case ASCII, or null when it is not a host.
 * DNS answers come from strangers, so nothing else may reach a log or an issue.
 */
export function normaliseHost(input: string): string | null {
  let host = input.trim().toLowerCase().replace(/\.$/, "");
  if (/[^\x00-\x7f]/.test(host)) host = domainToASCII(host);
  return HOST.test(host) ? host : null;
}

/** `mail.example.co.uk` becomes `example.co.uk`: the part that is registered and can expire. */
export function registrableDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: false, validateHostname: false });
}

export interface NameList {
  names: string[];
  invalid: string[];
}

/** Reads a list with one name per line. Commas, spaces and `#` comments are fine too. */
export function parseNames(text: string): NameList {
  const names = new Set<string>();
  const invalid: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const word of line.replace(/#.*/, "").split(/[\s,]+/)) {
      if (!word) continue;
      const host = normaliseHost(word.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""));
      if (host && registrableDomain(host)) names.add(host);
      else invalid.push(word);
    }
  }
  return { names: [...names], invalid };
}
