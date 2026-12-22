import { afterEach, expect, it, vi } from "vitest";
import { githubClient } from "../src/github.ts";

afterEach(() => vi.unstubAllGlobals());

it("does not trust a list that still names a closed issue", async () => {
  const issues: Record<string, object> = {
    "/issues/1": { number: 1, state: "closed", body: "old" },
    "/issues/2": { number: 2, state: "open", body: null },
    "/issues/3": { number: 3, state: "open", body: "x", pull_request: {} },
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.replace("https://api.test/repos/me/dns", "");
    const body = issues[path] ?? [1, 2, 3].map((number) => ({ number, state: "open", body: "" }));
    return new Response(JSON.stringify(body));
  });
  const github = githubClient({ token: "t", repository: "me/dns", apiUrl: "https://api.test" });
  expect(await github.openIssues()).toEqual([{ number: 2, body: "" }]);
});

it("explains a missing permission", async () => {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 403 }));
  const github = githubClient({ token: "t", repository: "me/dns", apiUrl: "https://api.test" });
  await expect(github.create("t", "b")).rejects.toThrow("issues: write");
});
