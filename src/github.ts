import { type GitHub, type Issue, LABEL } from "./issue.ts";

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
      const issues = await call<Array<Issue & { body: string | null; pull_request?: unknown }>>(
        "GET", `/issues?state=open&per_page=100&labels=${LABEL}`,
      );
      return issues.filter((i) => !i.pull_request).map((i) => ({ number: i.number, body: i.body ?? "" }));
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
