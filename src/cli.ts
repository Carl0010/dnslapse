import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { atLeast, check } from "./check.ts";
import { SystemDns } from "./dns.ts";
import { parseNames } from "./names.ts";
import { httpClient } from "./registry.ts";
import { toMarkdown, toText } from "./report.ts";
import type { Level } from "./types.ts";
import { HOMEPAGE, VERSION } from "./version.ts";

const HELP = `dnslapse ${VERSION}
Early warning when a domain that your email, website or DNS relies on is about to be lost.

Usage
  dnslapse example.com shop.example.com
  dnslapse --file domains.txt

Options
  -f, --file <path>      Read names from a file, one per line. # starts a comment
  -i, --ignore <domain>  Accept an outside domain. Can be repeated
  -a, --all              Also list every outside domain, not only problems
      --json             Print the full result as JSON
      --markdown         Print a report for an issue or a wiki
      --fail-on <level>  critical, warning (default), notice or never
      --dns <address>    Ask this DNS server, for example 1.1.1.1. Can be repeated
      --no-guess         Only check the names given, not www, autodiscover and DKIM names
  -h, --help             Show this help
  -v, --version          Show the version

Exit codes
  0  nothing at or above the --fail-on level
  1  something needs attention
  2  the check could not run, or is incomplete`;

class UsageError extends Error {}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        file: { type: "string", short: "f", multiple: true },
        ignore: { type: "string", short: "i", multiple: true },
        all: { type: "boolean", short: "a" },
        json: { type: "boolean" },
        markdown: { type: "boolean" },
        "fail-on": { type: "string", default: "warning" },
        dns: { type: "string", multiple: true },
        "no-guess": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) return print(HELP), 0;
  if (values.version) return print(VERSION), 0;

  const failOn = values["fail-on"];
  if (!["critical", "warning", "notice", "never"].includes(failOn)) {
    throw new UsageError("--fail-on must be critical, warning, notice or never.");
  }
  const servers = values.dns ?? [];
  const wrong = servers.find((server) => !isIP(server));
  if (wrong) throw new UsageError(`--dns needs an IP address, but got "${wrong}".`);

  const texts = [positionals.join("\n")];
  for (const path of values.file ?? []) {
    texts.push(await readFile(path, "utf8").catch(() => {
      throw new UsageError(`The file "${path}" could not be read.`);
    }));
  }
  const { names, invalid } = parseNames(texts.join("\n"));
  if (invalid.length) throw new UsageError(`Not a domain name: ${invalid.join(", ")}`);
  if (!names.length) throw new UsageError("Give at least one domain, for example: dnslapse example.com");
  const ignore = parseNames((values.ignore ?? []).join("\n"));
  if (ignore.invalid.length) throw new UsageError(`--ignore needs a domain name, but got: ${ignore.invalid.join(", ")}`);

  const report = await check({
    names,
    ignore: ignore.names,
    guessHosts: !values["no-guess"],
    dns: new SystemDns(servers),
    fetchJson: httpClient(`dnslapse/${VERSION} (+${HOMEPAGE})`),
  });

  if (values.json) print(JSON.stringify(report, null, 2));
  else if (values.markdown) print(toMarkdown(report).trimEnd());
  else {
    const color = process.stdout.isTTY === true && !process.env["NO_COLOR"];
    print(toText(report, { color, all: values.all ?? false, width: process.stdout.columns ?? 100 }).trimEnd());
  }
  if (failOn !== "never" && atLeast(report.findings, failOn as Level).length) return 1;
  return report.problems.length && failOn !== "never" ? 2 : 0;
}

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

// `exitCode` instead of `exit()`, so that long output is written in full when piped.
main().then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`dnslapse: ${message}\n${error instanceof UsageError ? "Run dnslapse --help to see the options.\n" : ""}`);
    process.exitCode = 2;
  },
);
