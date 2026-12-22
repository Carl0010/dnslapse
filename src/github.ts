import { type GitHub, LABEL } from "./issue.ts";

/** Talks to the GitHub REST API with the token that the workflow provides. */
export function githubClient(env: { token: string; repository: string; apiUrl: string }): GitHub {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${env.apiUrl}/repos/${env.repository}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.token}`,
        "content-type": "application/json",
        "user-agent": "dnslapse",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const hint = response.status === 403 || response.status === 404 ? ' The job needs "permissions: contents: read, issues: write", and issues must be turned on.' : "";
      throw new Error(`GitHub answered ${method} ${path || "/"} with error ${response.status}.${hint}`);
    }
    return (await response.json()) as T;
  };

  return {
    async isPublic() {
      return (await call<{ private: boolean }>("GET", "")).private !== true;
    },
    async openIssues() {
      type Listed = { number: number; state: string; body: string | null; pull_request?: unknown };
      const listed = await call<Listed[]>("GET", `/issues?state=open&per_page=100&labels=${LABEL}`);
      // The list runs some seconds behind and can still name an issue that was just closed.
      // An alert written there would reach nobody, so ask about each issue directly.
      const current = await Promise.all(listed.map((issue) => call<Listed>("GET", `/issues/${issue.number}`)));
      return current
        .filter((issue) => issue.state === "open" && !issue.pull_request)
        .map((issue) => ({ number: issue.number, body: issue.body ?? "" }));
    },
    async create(title, body) {
      return (await call<{ number: number }>("POST", "/issues", { title, body, labels: [LABEL] })).number;
    },
    async update(number, title, body) {
      await call("PATCH", `/issues/${number}`, { title, body });
    },
    async comment(number, body) {
      await call("POST", `/issues/${number}/comments`, { body });
    },
    async close(number) {
      await call("PATCH", `/issues/${number}`, { state: "closed", state_reason: "completed" });
    },
  };
}
