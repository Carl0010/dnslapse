/** What a name in your DNS does for you. It decides what a stranger could do with it. */
export type Role =
  | "spf"
  | "dmarc-reports"
  | "tls-reports"
  | "mail-server"
  | "nameserver"
  | "alias"
  | "dkim";

/** One place where one of your names relies on somebody else's domain. */
export interface Reference {
  /** The name you own, for example `example.com` or `www.example.com`. */
  owner: string;
  role: Role;
  /** The exact host the record points at. */
  host: string;
  /** The registrable domain behind that host. This is the thing that can expire. */
  domain: string;
  /** Every hop from your record to the host, in reading order. */
  path: string[];
  /** True when your own record names it, false when a vendor's record does. */
  direct: boolean;
}

export type RegistrationState = "registered" | "unregistered" | "unknown";

export interface Registration {
  domain: string;
  state: RegistrationState;
  /** True when the registry itself answered, false when only DNS could be asked. */
  fromRegistry: boolean;
  /** Lower-case status phrases, for example `redemption period`. */
  statuses: string[];
  nameservers: string[];
  resolves: boolean | null;
  registered?: Date;
  /** The date the registry shows. It often moves on a year before anyone has paid. */
  expires?: Date;
  registrar?: string;
  /** The date the registrar shows, which is the one that has been paid for. */
  paidUntil?: Date;
  /** When the registrar's answer was current. */
  paidAsOf?: Date;
  /** Set when the registrar was asked and gave no usable date. */
  registrarSilent?: boolean;
  /** Why the state is unknown. */
  note?: string;
}

export type Level = "critical" | "warning" | "notice";

export type FindingKind =
  | "unregistered"
  | "pending-delete"
  | "redemption"
  | "expired"
  | "hold"
  | "expired-nameservers"
  | "new-owner"
  | "expiring"
  | "unreachable"
  | "unconfirmed"
  | "unchecked";

export interface Finding {
  /** Stable between runs, so alerts can be compared. */
  id: string;
  level: Level;
  kind: FindingKind;
  domain: string;
  /** True when this is a domain you listed as your own. */
  owned: boolean;
  title: string;
  why: string;
  fix: string;
  references: Reference[];
  suggestion?: string;
}

/** A name that could not be read. The run is incomplete, which is not the same as clean. */
export interface Problem {
  name: string;
  message: string;
}

export interface Report {
  schemaVersion: 1;
  checkedAt: string;
  names: string[];
  dependencies: Array<{ registration: Registration; references: Reference[]; owned: boolean }>;
  findings: Finding[];
  ignored: string[];
  problems: Problem[];
}
