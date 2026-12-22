const IDENTITY_DIGITAL = "https://rdap.identitydigital.services/rdap/";

/**
 * Registry servers that work but are missing from the official IANA list.
 * Each one was checked on 22 December 2026 with a registered and an unregistered name.
 * The IANA list wins as soon as it has an entry.
 */
export const EXTRA_SERVERS: Record<string, string> = {
  io: IDENTITY_DIGITAL,
  me: IDENTITY_DIGITAL,
  sh: IDENTITY_DIGITAL,
  ch: "https://rdap.nic.ch/",
  de: "https://rdap.denic.de/",
  li: "https://rdap.nic.li/",
  so: "https://rdap.nic.so/",
  us: "https://rdap.nic.us/",
};
