// Shared by the profile card scripts. Uses only Node built-ins.
const { GITHUB_TOKEN, GRAPH_USER } = process.env;
if (!GITHUB_TOKEN || !GRAPH_USER) {
  throw new Error("GITHUB_TOKEN and GRAPH_USER must be set");
}

export const login = GRAPH_USER;

export const colors = {
  surface: "#0d1117",
  grid: "#21262d",
  text: "#e6edf3",
  muted: "#9198a1",
  series: "#6366F1",
};

export const font = `-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif`;

export const fmt = (v) => v.toLocaleString("en-US");
export const plural = (v, noun) => `${fmt(v)} ${noun}${v === 1 ? "" : "s"}`;
export const isCount = (v) => Number.isInteger(v) && v >= 0;

// Throws on any failure so callers never draw from a partial response.
export async function github(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "profile-cards",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);

  const body = await res.json();
  if (body.errors?.length) {
    throw new Error(`GitHub API error: ${body.errors.map((e) => e.message).join("; ")}`);
  }
  if (!body.data?.user) throw new Error(`GitHub returned no data for ${login}`);
  return body.data;
}
