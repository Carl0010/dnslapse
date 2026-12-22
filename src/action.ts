import { appendFile, readFile } from "node:fs/promises";
import { check } from "./check.ts";
import { SystemDns } from "./dns.ts";
import { githubClient } from "./github.ts";
import { syncIssue } from "./issue.ts";
import { parseNames } from "./names.ts";
import { httpClient } from "./registry.ts";
import { summary, toMarkdown } from "./report.ts";
import type { Level } from "./types.ts";
import { HOMEPAGE, VERSION } from "./version.ts";

const env = process.env;
const input = (name: string) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();

async function main(): Promise<void> {
  const texts = [input("domains")];
  const file = input("file");
  if (file) {
    texts.push(await readFile(file, "utf8").catch(() => {
      throw new Error(`The file "${file}" could not be read. Does the job run actions/checkout first?`);
    }));
  }
  const { names, invalid } = parseNames(texts.join("\n"));
  if (invalid.length) throw new Error(`Not a domain name: ${invalid.join(", ")}`);
  if (!names.length) throw new Error('Set "domains" or "file" to say what to check.');
  const ignore = parseNames(input("ignore"));
  if (ignore.invalid.length) throw new Error(`"ignore" has something that is not a domain: ${ignore.invalid.join(", ")}`);
  const level = input("level") || "warning";
  if (!["critical", "warning", "notice"].includes(level)) throw new Error('"level" must be critical, warning or notice.');

  const github = githubClient({
    token: input("token"),
    repository: env["GITHUB_REPOSITORY"] ?? "",
    apiUrl: env["GITHUB_API_URL"] ?? "https://api.github.com",
  });
  // A public issue would tell strangers which domain to buy. Decide before anything is printed.
  if (input("allow-public") !== "true" && (await github.isPublic())) {
    throw new Error(
      "This repository is public, so a report here would show strangers which domain to buy. Use a private repository, or set allow-public: true if you accept that.",
    );
  }

  const report = await check({
    names,
    ignore: ignore.names,
    dns: new SystemDns(),
    fetchJson: httpClient(`dnslapse/${VERSION} (+${HOMEPAGE})`),
  });
  const outcome = await syncIssue(report, level as Level, github);

  console.log(summary(report));
  if (outcome.issue) console.log(`Issue #${outcome.issue}: ${outcome.action}.`);
  for (const problem of report.problems) command("warning", `${problem.name}: ${problem.message}`);
  if (env["GITHUB_STEP_SUMMARY"]) await appendFile(env["GITHUB_STEP_SUMMARY"], toMarkdown(report));
  if (env["GITHUB_OUTPUT"]) {
    await appendFile(env["GITHUB_OUTPUT"], `findings=${report.findings.length}\nissue=${outcome.issue ?? ""}\n`);
  }
}

/** Writes a workflow message. Escaped, so that no text can start a command of its own. */
function command(type: "warning" | "error", message: string): void {
  console.log(`::${type}::${message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`);
}

main().catch((error: unknown) => {
  command("error", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
