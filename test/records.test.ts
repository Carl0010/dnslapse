import { describe, expect, it } from "vitest";
import { editDistance, probablyMeant } from "../src/lookalike.ts";
import { normaliseHost, parseNames, registrableDomain } from "../src/names.ts";
import { parseReportHosts, parseSpf } from "../src/records.ts";

const hosts = (text: string) => parseSpf(text)?.map((target) => target.host);

describe("SPF", () => {
  it("finds every kind of host", () => {
    expect(hosts("v=spf1 include:_spf.a.com a:mail.b.com/24 mx:c.com//64 ?exists:d.com ip4:1.2.3.4 ~all")).toEqual([
      "_spf.a.com", "mail.b.com", "c.com", "d.com",
    ]);
  });
  it("keeps the certain part of a macro", () => {
    expect(hosts("v=spf1 include:%{i}._ip.%{h}._ehlo.%{d}._spf.vendor.com -all")).toEqual(["_spf.vendor.com"]);
    expect(hosts("v=spf1 exists:%{i}spf.vendor.com -all")).toEqual(["vendor.com"]);
    expect(hosts("v=spf1 include:_spf.%{d} -all")).toEqual([]);
  });
  it("ignores what receivers ignore", () => {
    expect(hosts("v=spf1 -all include:late.com")).toEqual([]);
    expect(hosts("v=spf1 redirect=other.com ~all")).toEqual([]);
    expect(hosts("v=spf1 redirect=other.com")).toEqual(["other.com"]);
  });
  it("is not fooled by other text records", () => {
    expect(parseSpf("v=spf10 include:a.com")).toBeNull();
    expect(parseSpf("google-site-verification=abc")).toBeNull();
  });
});

describe("report addresses", () => {
  it("reads several addresses and size limits", () => {
    expect(parseReportHosts("v=DMARC1; p=none; rua=mailto:a@one.com!10m, mailto:b@two.com ;ruf=mailto:c@one.com", "DMARC1")).toEqual(["one.com", "two.com"]);
  });
  it("reads web addresses in TLS reporting", () => {
    expect(parseReportHosts("v=TLSRPTv1; rua=https://tls.vendor.com/v1", "TLSRPTv1")).toEqual(["tls.vendor.com"]);
  });
  it("needs the version first", () => {
    expect(parseReportHosts("p=none; v=DMARC1; rua=mailto:a@one.com", "DMARC1")).toBeNull();
  });
});

describe("names", () => {
  it("accepts comments, links, capitals and other scripts", () => {
    expect(parseNames("Example.com. # main\nhttps://shop.example.com/cart, münchen.de")).toEqual({
      names: ["example.com", "shop.example.com", "xn--mnchen-3ya.de"], invalid: [],
    });
  });
  it("reports what is not a domain", () => {
    expect(parseNames("com localhost 10.0.0.1").invalid).toEqual(["com", "localhost", "10.0.0.1"]);
  });
  it("finds the part that is registered", () => {
    expect(registrableDomain("_spf.mail.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("someone.github.io")).toBe("github.io");
  });
  it("refuses text that could break a log or an issue", () => {
    for (const bad of ["a.com\n::error::x", "`a`.com", "a b.com", "<b>.com", "", ".com"]) expect(normaliseHost(bad)).toBeNull();
  });
});

describe("misspellings", () => {
  it("spots a slip", () => {
    expect(probablyMeant("gogle.com", [])).toBe("google.com");
    expect(probablyMeant("sendgird.net", [])).toBe("sendgrid.net");
    expect(probablyMeant("exmaple-company.com", ["example-company.com"])).toBe("example-company.com");
  });
  it("stays quiet about unrelated names", () => {
    expect(probablyMeant("oldvendor.com", [])).toBeUndefined();
    expect(probablyMeant("google.com", [])).toBeUndefined();
  });
  it("counts a swap as one slip", () => expect(editDistance("ab", "ba")).toBe(1));
});
