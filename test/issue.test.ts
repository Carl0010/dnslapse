import { describe, expect, it } from "vitest";
import { check } from "../src/check.ts";
import { syncIssue } from "../src/issue.ts";
import { fakeDns, fakeGitHub, fakeRegistry, NOW, type FakeDomain } from "./fakes.ts";
import type { Reply } from "../src/registry.ts";

const report = (domains: Record<string, FakeDomain>, overrides: Record<string, Reply> = {}) =>
  check({
    names: ["example.com"],
    now: NOW,
    sleep: async () => {},
    dns: fakeDns({
      "example.com": { txt: ["v=spf1 include:one.com include:two.com"], ns: ["ns1.example.com"] },
      "one.com": { ns: ["ns1.host.net"] },
      "two.com": { ns: ["ns1.host.net"] },
    }),
    fetchJson: fakeRegistry({ "example.com": {}, "one.com": {}, "two.com": {}, ...domains }, overrides),
  });
const lapsing: FakeDomain = { status: ["redemption period"] };

describe("the GitHub issue", () => {
  it("lives through a whole story", async () => {
    const { github, log, issues } = fakeGitHub();
    expect(await syncIssue(await report({}), "warning", github)).toEqual({ action: "none" });
    expect(await syncIssue(await report({ "one.com": lapsing }), "warning", github)).toEqual({ action: "created", issue: 7 });
    expect(await syncIssue(await report({ "one.com": lapsing }), "warning", github)).toEqual({ action: "updated", issue: 7 });
    await syncIssue(await report({ "one.com": lapsing, "two.com": { status: ["client hold"] } }), "warning", github);
    expect(issues).toHaveLength(1);
    expect(await syncIssue(await report({}), "warning", github)).toEqual({ action: "closed", issue: 7 });
    expect(log).toEqual([
      "create Domain at risk: one.com",
      "update Domain at risk: one.com",
      "update Domain at risk: one.com and 1 more",
      "comment New since the last run:",
      "comment Everything that was reported here is resolved. Closing.",
      "close",
    ]);
  });

  it("comments again when a warning becomes critical", async () => {
    const { github, log } = fakeGitHub();
    await syncIssue(await report({ "one.com": { status: ["client hold"] } }), "warning", github);
    await syncIssue(await report({ "one.com": lapsing }), "warning", github);
    expect(log.at(-1)).toBe("comment New since the last run:");
  });

  it("stays open when the registry did not answer", async () => {
    const { github, log } = fakeGitHub();
    await syncIssue(await report({ "one.com": lapsing }), "warning", github);
    const silent = await report({}, { "https://registry.test/v1/domain/one.com": { status: 503 } });
    expect(await syncIssue(silent, "warning", github)).toEqual({ action: "kept", issue: 7 });
    expect(log).toHaveLength(1);
  });

  it("cleans up when two quick runs opened an issue each", async () => {
    const { github, log, issues } = fakeGitHub();
    const bad = await report({ "one.com": lapsing });
    await syncIssue(bad, "warning", github);
    issues.unshift({ number: 9, body: issues[0]!.body });
    expect(await syncIssue(bad, "warning", github)).toEqual({ action: "updated", issue: 7 });
    expect(issues.map((issue) => issue.number)).toEqual([7]);
    expect(log).toContain("comment Duplicate of #7. Closing.");
  });

  it("leaves other issues alone", async () => {
    const { github, issues } = fakeGitHub({ issues: [{ number: 3, body: "Something else" }] });
    await syncIssue(await report({ "one.com": lapsing }), "warning", github);
    expect(issues.map((issue) => issue.number)).toEqual([3, 7]);
  });

  it("respects the chosen level", async () => {
    const { github } = fakeGitHub();
    expect(await syncIssue(await report({ "one.com": { status: ["client hold"] } }), "critical", github)).toEqual({ action: "none" });
  });
});
