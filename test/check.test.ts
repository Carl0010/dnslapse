import { describe, expect, it } from "vitest";
import { check } from "../src/check.ts";
import { toMarkdown, toText } from "../src/report.ts";
import type { Dns } from "../src/dns.ts";
import type { FetchJson } from "../src/registry.ts";
import { daysFromNow, fakeDns, fakeRegistry, type FakeDomain, NOW } from "./fakes.ts";

const run = (dns: Dns, fetchJson: FetchJson, names = ["example.com"], ignore: string[] = []) =>
  check({ names, ignore, dns, fetchJson, now: NOW, sleep: async () => {} });

/** One company whose SPF record names one vendor. */
async function vendor(domain: FakeDomain | null, vendorDns: object | null = { ns: ["ns1.host.net"] }) {
  const dns = fakeDns({
    "example.com": { txt: ["v=spf1 include:_spf.vendor.com -all"], ns: ["ns1.example.com"] },
    ...(vendorDns ? { "vendor.com": vendorDns } : {}),
  });
  const report = await run(dns, fakeRegistry({ "example.com": {}, ...(domain ? { "vendor.com": domain } : {}) }));
  return report.findings.find((finding) => finding.domain === "vendor.com");
}

describe("finding what you rely on", () => {
  it("follows SPF into a vendor's own record", async () => {
    const dns = fakeDns({
      "example.com": { txt: ["v=spf1 include:_spf.vendor.com -all"], ns: ["ns1.example.com"] },
      "_spf.vendor.com": { txt: ["v=spf1 include:old-partner.com ~all"] },
      "vendor.com": { ns: ["ns1.host.net"] },
    });
    const report = await run(dns, fakeRegistry({ "example.com": {}, "vendor.com": {} }));
    const [finding] = report.findings;
    expect(finding).toMatchObject({ domain: "old-partner.com", level: "critical", kind: "unregistered" });
    expect(finding!.references[0]).toMatchObject({ direct: false, path: ["example.com has include:_spf.vendor.com", "_spf.vendor.com has include:old-partner.com"] });
    expect(finding!.fix).toContain("Ask that vendor");
  });

  it("covers reports, mail, name servers, aliases and DKIM", async () => {
    const dns = fakeDns({
      "example.com": { mx: ["mx.mailhost.com"], ns: ["ns1.dnshost.net"] },
      "_dmarc.example.com": { cname: ["example.dmarchost.com"], txt: ["v=DMARC1; p=none; rua=mailto:x@reports.net"] },
      "_smtp._tls.example.com": { txt: ["v=TLSRPTv1; rua=mailto:x@tlsreports.net"] },
      "www.example.com": { cname: ["shop.hosting.com"] },
      "shop.hosting.com": { cname: ["edge.cdn.net"] },
      "s1._domainkey.example.com": { cname: ["s1.signer.com"] },
    });
    const report = await run(dns, fakeRegistry({}));
    const roles = Object.fromEntries(report.dependencies.filter((d) => !d.owned).map((d) => [d.registration.domain, d.references[0]!.role]));
    expect(roles).toEqual({
      "mailhost.com": "mail-server", "dnshost.net": "nameserver", "dmarchost.com": "dmarc-reports", "reports.net": "dmarc-reports",
      "tlsreports.net": "tls-reports", "hosting.com": "alias", "cdn.net": "alias", "signer.com": "dkim",
    });
  });

  it("survives records that point at each other", async () => {
    const dns = fakeDns({
      "example.com": { txt: ["v=spf1 include:a.com"], ns: ["ns1.example.com"] },
      "a.com": { txt: ["v=spf1 include:b.com"] },
      "b.com": { txt: ["v=spf1 include:a.com"], cname: ["b.com"] },
      "www.example.com": { cname: ["x.example.com"] },
      "x.example.com": { cname: ["www.example.com"] },
    });
    expect((await run(dns, fakeRegistry({}))).dependencies).toHaveLength(3);
  });

  it("does not treat your other domains as outside ones", async () => {
    const dns = fakeDns({ "example.com": { txt: ["v=spf1 include:example.net"], ns: ["ns1.example.net"] }, "example.net": { ns: ["ns1.example.net"] } });
    const report = await run(dns, fakeRegistry({ "example.com": {}, "example.net": {} }), ["example.com", "example.net"]);
    expect(report.findings).toEqual([]);
    expect(report.dependencies.every((d) => d.owned)).toBe(true);
  });
});

describe("judging an outside domain", () => {
  it("says nothing about a healthy one", async () => expect(await vendor({})).toBeUndefined());

  it("needs the registry and DNS to agree that it is gone", async () => {
    expect(await vendor(null, null)).toMatchObject({ level: "critical", kind: "unregistered" });
    expect(await vendor(null, { ns: "error" })).toMatchObject({ level: "notice", kind: "unchecked" });
    expect(await vendor(null)).toBeUndefined(); // for example .ac.uk names, which the registry does not list
  });

  it("knows the last stages", async () => {
    expect(await vendor({ status: ["redemption period"] })).toMatchObject({ level: "critical", kind: "redemption" });
    expect(await vendor({ status: ["pendingDelete", "redemptionPeriod"] })).toMatchObject({ kind: "redemption" });
    expect(await vendor({ status: ["pending delete"] })).toMatchObject({ level: "critical", kind: "pending-delete" });
  });

  it("sees through a registry date that moved on by itself", async () => {
    const finding = await vendor({ expires: daysFromNow(365 - 25), registrarPaid: daysFromNow(-25) });
    expect(finding).toMatchObject({ level: "warning", kind: "expired" });
    expect(finding!.why).toContain("not proof of payment");
  });

  it("trusts a renewal that the registrar confirms", async () => {
    expect(await vendor({ expires: daysFromNow(340), registrarPaid: daysFromNow(340) })).toBeUndefined();
  });

  it("does not raise an alarm on the renewal day itself", async () => {
    expect(await vendor({ expires: daysFromNow(364), registrarPaid: daysFromNow(-1) })).toMatchObject({ level: "notice" });
  });

  it("does not call an old answer from the registrar late", async () => {
    const finding = await vendor({ expires: daysFromNow(345), registrarPaid: daysFromNow(-20), registrarAsOf: daysFromNow(-19) });
    expect(finding).toMatchObject({ level: "notice" });
    expect(finding!.why).toContain("That answer dates from 3 December 2026");
  });

  it("admits when the registrar stays silent", async () => {
    expect(await vendor({ expires: daysFromNow(350) })).toMatchObject({ level: "notice", kind: "unconfirmed" });
  });

  it("only asks the registrar when it matters", async () => {
    const registry = fakeRegistry({ "example.com": { expires: daysFromNow(150) } });
    await run(fakeDns({ "example.com": { ns: ["ns1.example.com"] } }), registry);
    expect(registry.calls.filter((url) => url.includes("registrar.test"))).toEqual([]);
  });

  it("notices holds, parked name servers and new owners", async () => {
    expect(await vendor({ status: ["client hold"], registrarPaid: daysFromNow(200) })).toMatchObject({ level: "warning", kind: "hold" });
    expect(await vendor({ nameservers: ["NS1.DNS-EXPIRED.COM"] })).toMatchObject({ level: "warning", kind: "expired-nameservers" });
    expect(await vendor({ registered: daysFromNow(-12) })).toMatchObject({ level: "warning", kind: "new-owner" });
  });

  it("only mentions a coming renewal date", async () => {
    expect(await vendor({ expires: daysFromNow(9) })).toMatchObject({ level: "notice", kind: "expiring" });
    expect(await vendor({ expires: daysFromNow(29) })).toBeUndefined();
  });

  it("names the likely misspelling", async () => {
    const dns = fakeDns({ "example.com": { txt: ["v=spf1 include:_spf.gogle.com"], ns: ["ns1.example.com"] } });
    const report = await run(dns, fakeRegistry({ "example.com": {} }));
    expect(report.findings[0]).toMatchObject({ domain: "gogle.com", suggestion: "google.com" });
  });
});

describe("your own domain", () => {
  const own = async (domain: FakeDomain) =>
    (await run(fakeDns({ "example.com": { ns: ["ns1.example.com"] } }), fakeRegistry({ "example.com": domain }))).findings[0];
  it("warns 30 days ahead", async () => {
    expect(await own({ expires: daysFromNow(25) })).toMatchObject({ level: "warning", kind: "expiring", owned: true });
  });
  it("warns at once when it is not paid", async () => {
    expect(await own({ expires: daysFromNow(364), registrarPaid: daysFromNow(-1) })).toMatchObject({ level: "warning", kind: "expired" });
  });
  it("does not call a new domain suspicious", async () => expect(await own({ registered: daysFromNow(-5) })).toBeUndefined());
});

describe("when something does not answer", () => {
  it("reports a record that could not be read", async () => {
    const report = await run(fakeDns({ "example.com": { txt: "error", ns: ["ns1.example.com"] } }), fakeRegistry({ "example.com": {} }));
    expect(report.problems).toEqual([{ name: "example.com", message: "The SPF record at example.com could not be read (ESERVFAIL)" }]);
  });
  it("retries, then says that the registry failed", async () => {
    const url = "https://registry.test/v1/domain/example.com";
    const registry = fakeRegistry({}, { [url]: { status: 503 } });
    const report = await run(fakeDns({ "example.com": { ns: ["ns1.example.com"] } }), registry);
    expect(registry.calls.filter((call) => call === url)).toHaveLength(3);
    expect(report.findings[0]).toMatchObject({ level: "notice", kind: "unchecked", why: "registry.test answered with error 503." });
  });
  it("stops when the list of registries is missing", async () => {
    const registry = fakeRegistry({}, { "https://data.iana.org/rdap/dns.json": new Error("offline") });
    await expect(run(fakeDns({}), registry)).rejects.toThrow("The list of domain registries could not be read");
  });
  it("falls back to DNS where a registry publishes nothing", async () => {
    const dns = fakeDns({ "example.com": { txt: ["v=spf1 include:here.co include:gone.co"], ns: ["ns1.example.com"] }, "here.co": { ns: ["ns1.here.co"] } });
    const report = await run(dns, fakeRegistry({ "example.com": {} }));
    expect(report.findings).toMatchObject([{ domain: "gone.co", level: "warning" }]);
    expect(toText(report)).toContain("1 domain could only be checked through DNS");
  });
});

describe("reports", () => {
  it("lists what was ignored", async () => {
    const dns = fakeDns({ "example.com": { txt: ["v=spf1 include:gone.com"], ns: ["ns1.example.com"] } });
    const report = await run(dns, fakeRegistry({ "example.com": {} }), ["example.com"], ["gone.com"]);
    expect(report.findings).toEqual([]);
    expect(toText(report)).toContain("Ignored as you asked: gone.com.");
  });
  it("keeps hostile record text harmless", async () => {
    const dns = fakeDns({
      "example.com": { txt: ["v=spf1 include:_spf.vendor.com"], ns: ["ns1.example.com"] },
      "_spf.vendor.com": { txt: ["v=spf1 exists:%{i}`@everyone`<img>.gone.com"] },
      "vendor.com": { ns: ["ns1.host.net"] },
    });
    const text = toMarkdown(await run(dns, fakeRegistry({ "example.com": {}, "vendor.com": {} })));
    expect(text).toContain("gone.com");
    expect(text).not.toMatch(/`@everyone`/);
    expect(text.split("\n").filter((line) => line.includes("<img>")).every((line) => /`[^`]*<img>[^`]*`/.test(line))).toBe(true);
  });
});
