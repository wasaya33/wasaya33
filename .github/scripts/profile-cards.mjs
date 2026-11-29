// Draws the stats, languages and streak cards and the followers badge in
// assets/ from GitHub data. All of them are built before any file is written,
// so a failed run leaves the last good images in place. Only public repos,
// pull requests and issues count.
import { mkdir, writeFile } from "node:fs/promises";
import { colors as c, fmt, font, github, isCount, login, plural } from "./shared.mjs";

const TIME_ZONE = process.env.TIME_ZONE || "UTC";
const MAX_LANGUAGES = 6;
const DAY = 86_400_000;

// ---------- Data ----------

async function fetchProfile() {
  const data = await github(
    `query Profile($login: String!, $prs: String!, $issues: String!) {
      user(login: $login) {
        createdAt
        followers { totalCount }
        repositoriesContributedTo(
          privacy: PUBLIC
          contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]
        ) { totalCount }
        contributionsCollection {
          contributionYears
          totalCommitContributions
          totalPullRequestReviewContributions
        }
      }
      prs: search(query: $prs, type: ISSUE) { issueCount }
      issues: search(query: $issues, type: ISSUE) { issueCount }
    }`,
    {
      login,
      // user.pullRequests would include private ones if the token can see them.
      prs: `author:${login} is:pr is:public`,
      issues: `author:${login} is:issue is:public`,
    },
  );
  const { user } = data;
  const activity = user.contributionsCollection;
  const profile = {
    commits: activity.totalCommitContributions,
    reviews: activity.totalPullRequestReviewContributions,
    prs: data.prs.issueCount,
    issues: data.issues.issueCount,
    contributedTo: user.repositoriesContributedTo.totalCount,
    followers: user.followers.totalCount,
    // Imported commits can be older than the account.
    firstYear: Math.min(new Date(user.createdAt).getUTCFullYear(), ...activity.contributionYears),
  };
  if (!Object.values(profile).every(isCount)) throw new Error("Unexpected profile data");
  return profile;
}

async function fetchRepos() {
  const repos = [];
  let after = null;
  do {
    const { user } = await github(
      `query Repos($login: String!, $after: String) {
        user(login: $login) {
          repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC) {
            pageInfo { hasNextPage endCursor }
            nodes {
              name
              isFork
              stargazerCount
              languages(first: 100, orderBy: { field: SIZE, direction: DESC }) {
                edges { size node { name } }
              }
            }
          }
        }
      }`,
      { login, after },
    );
    const { nodes, pageInfo } = user.repositories;
    repos.push(...nodes);
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);
  if (!repos.every((r) => r && isCount(r.stargazerCount))) throw new Error("Unexpected repo data");
  return repos;
}

async function fetchDays(firstYear) {
  // sv-SE formats dates as YYYY-MM-DD, so they can be compared as text.
  const now = new Date();
  const today = now.toLocaleDateString("sv-SE", { timeZone: TIME_ZONE });
  const counts = new Map();
  for (let year = firstYear; year <= now.getUTCFullYear(); year++) {
    const { user } = await github(
      `query Year($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            contributionCalendar {
              weeks { contributionDays { date contributionCount } }
            }
          }
        }
      }`,
      { login, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
    );
    for (const week of user.contributionsCollection.contributionCalendar.weeks) {
      for (const day of week.contributionDays) {
        // The current year includes future days with a count of 0.
        if (day.date <= today) counts.set(day.date, day.contributionCount);
      }
    }
  }

  const days = [...counts]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const gap = days.some(
    (d, i) => i > 0 && Date.parse(d.date) - Date.parse(days[i - 1].date) !== DAY,
  );
  // Just after midnight, GitHub (on UTC) may not list today yet.
  const isCurrent = days.length && Date.parse(today) - Date.parse(days.at(-1).date) <= DAY;
  if (gap || !isCurrent || !days.every((d) => isCount(d.count))) {
    throw new Error("Unexpected contribution data");
  }
  return { days, today };
}

// ---------- Calculations ----------

// Same formula as github-readme-stats (MIT), so the grade stays comparable:
// https://github.com/anuraghazra/github-readme-stats/blob/master/src/calculateRank.js
function grade({ commits, prs, issues, reviews, stars, followers }) {
  const exponential = (v) => 1 - 2 ** -v;
  const logNormal = (v) => v / (1 + v);
  const score =
    (2 * exponential(commits / 250) +
      3 * exponential(prs / 50) +
      exponential(issues / 25) +
      exponential(reviews / 2) +
      4 * logNormal(stars / 50) +
      logNormal(followers / 10)) /
    12;
  const percentile = (1 - score) * 100;
  const thresholds = [1, 12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100];
  const levels = ["S", "A+", "A", "A-", "B+", "B", "B-", "C+", "C"];
  return { score, level: levels[thresholds.findIndex((t) => percentile <= t)] };
}

// Share of code by size. Forks aren't the user's own code, and the profile repo
// holds these scripts, so both are left out.
function topLanguages(repos) {
  const sizes = new Map();
  for (const repo of repos) {
    if (repo.isFork || repo.name.toLowerCase() === login.toLowerCase()) continue;
    for (const { size, node } of repo.languages?.edges ?? []) {
      sizes.set(node.name, (sizes.get(node.name) ?? 0) + size);
    }
  }
  const total = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  if (total === 0) return [];

  const ranked = [...sizes]
    .map(([name, size]) => ({ name, share: size / total }))
    .sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
  if (ranked.length <= MAX_LANGUAGES) return ranked;
  const top = ranked.slice(0, MAX_LANGUAGES - 1);
  const rest = ranked.slice(MAX_LANGUAGES - 1).reduce((sum, l) => sum + l.share, 0);
  return [...top, { name: "Other", share: rest }];
}

function streaks({ days, today }) {
  let run = null;
  let longest = null;
  for (const { date, count } of days) {
    if (count > 0) {
      run = { start: run?.start ?? date, end: date, length: (run?.length ?? 0) + 1 };
      if (run.length > (longest?.length ?? 0)) longest = run;
    } else if (date !== today) {
      // Today isn't over, so a 0 so far doesn't end the streak.
      run = null;
    }
  }
  return {
    total: days.reduce((sum, d) => sum + d.count, 0),
    first: days.find((d) => d.count > 0)?.date,
    current: run,
    longest,
    thisYear: today.slice(0, 4),
  };
}

// ---------- Drawing ----------

const n = (v) => Number(v.toFixed(1));
const esc = (s) =>
  s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function card({ width, height, heading, desc, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">
<title id="title">${esc(heading)}</title>
<desc id="desc">${esc(desc)}</desc>
<style>
text { font-family: ${font}; font-size: 14px; fill: ${c.text}; }
.heading { font-size: 18px; font-weight: 600; }
.muted { fill: ${c.muted}; }
.small { font-size: 12px; fill: ${c.muted}; }
.value { font-weight: 600; }
.grade { font-size: 26px; font-weight: 600; }
.figure { font-size: 34px; font-weight: 600; }
.unit { font-size: 16px; font-weight: 400; fill: ${c.muted}; }
</style>
<rect width="${width}" height="${height}" rx="6" fill="${c.surface}"/>
<text x="24" y="36" class="heading">${esc(heading)}</text>
${body.join("\n")}
</svg>
`;
}

function statsCard(stats) {
  const rows = [
    ["Stars earned", stats.stars],
    ["Commits (last year)", stats.commits],
    ["Pull requests", stats.prs],
    ["Issues", stats.issues],
    ["Contributed to (last year)", stats.contributedTo],
  ];
  const { score, level } = grade(stats);
  const ring = { x: 338, y: 112, r: 38 };
  const length = 2 * Math.PI * ring.r;
  const circle = `cx="${ring.x}" cy="${ring.y}" r="${ring.r}" fill="none" stroke="${c.series}" stroke-width="6"`;

  return card({
    width: 415,
    height: 208,
    heading: "GitHub stats",
    desc: `${rows.map(([label, value]) => `${label}: ${fmt(value)}`).join(". ")}. Grade: ${level}.`,
    body: [
      ...rows.flatMap(([label, value], i) => [
        `<text x="24" y="${74 + i * 28}" class="muted">${esc(label)}</text>`,
        `<text x="264" y="${74 + i * 28}" text-anchor="end" class="value">${fmt(value)}</text>`,
      ]),
      `<circle ${circle} stroke-opacity="0.2"/>`,
      // A zero-length dash with round ends would still draw a dot.
      ...(score > 0
        ? [`<circle ${circle} stroke-linecap="round" stroke-dasharray="${n(score * length)} ${n(length)}" transform="rotate(-90 ${ring.x} ${ring.y})"/>`]
        : []),
      `<text x="${ring.x}" y="${ring.y + 9}" text-anchor="middle" class="grade">${level}</text>`,
      `<text x="${ring.x}" y="${ring.y + 66}" text-anchor="middle" class="small">Grade</text>`,
    ],
  });
}

function languagesCard(languages) {
  const bar = { x: 164, width: 160, height: 8 };
  const percent = (share) => (share < 0.0005 ? "<0.1%" : `${(share * 100).toFixed(1)}%`);
  const largest = Math.max(...languages.map((l) => l.share));

  const body = languages.flatMap(({ name, share }, i) => {
    const y = 74 + i * 23;
    const top = y - 9;
    const w = Math.max(2, n((share / largest) * bar.width));
    const r = Math.min(4, w);
    const label = name.length > 16 ? `${name.slice(0, 15)}…` : name;
    return [
      `<text x="24" y="${y}" class="muted">${esc(label)}</text>`,
      // Square at the baseline, rounded at the data end.
      `<path d="M${bar.x},${top}h${n(w - r)}a${r},4 0 0 1 0,${bar.height}h${n(r - w)}z" fill="${c.series}"/>`,
      `<text x="391" y="${y}" text-anchor="end" class="value">${esc(percent(share))}</text>`,
    ];
  });

  return card({
    width: 415,
    height: 208,
    heading: "Most used languages",
    desc: languages.length
      ? `Share of code in public repositories: ${languages.map((l) => `${l.name} ${percent(l.share)}`).join(", ")}.`
      : "No code in public repositories yet.",
    body: body.length ? body : [`<text x="24" y="74" class="muted">No public code yet</text>`],
  });
}

function streakCard({ total, first, current, longest, thisYear }) {
  const width = 560;
  const height = 176;
  const day = (date, withYear) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
      ...(withYear && { year: "numeric" }),
    });
  const range = (streak) => {
    if (!streak) return "No streak yet";
    const { start, end } = streak;
    const endText = day(end, end.slice(0, 4) !== thisYear || start.slice(0, 4) !== thisYear);
    if (start === end) return endText;
    return `${day(start, start.slice(0, 4) !== end.slice(0, 4))} – ${endText}`;
  };
  const columns = [
    { label: "Total contributions", value: total, note: first ? `Since ${day(first, true)}` : "None yet" },
    { label: "Current streak", value: current?.length ?? 0, unit: "day", note: current ? range(current) : "No active streak" },
    { label: "Longest streak", value: longest?.length ?? 0, unit: "day", note: range(longest) },
  ];
  const columnWidth = width / columns.length;

  return card({
    width,
    height,
    heading: "Contribution streak",
    desc: columns
      .map((col) => `${col.label}: ${col.unit ? plural(col.value, col.unit) : fmt(col.value)} (${col.note})`)
      .join(". ") + ".",
    body: columns.flatMap(({ label, value, unit, note }, i) => {
      const x = n(columnWidth * (i + 0.5));
      const unitText = unit ? ` <tspan class="unit">${value === 1 ? unit : `${unit}s`}</tspan>` : "";
      const divider = n(columnWidth * i);
      return [
        ...(i > 0 ? [`<line x1="${divider}" x2="${divider}" y1="66" y2="${height - 24}" stroke="${c.grid}"/>`] : []),
        `<text x="${x}" y="98" text-anchor="middle" class="figure">${fmt(value)}${unitText}</text>`,
        `<text x="${x}" y="125" text-anchor="middle">${label}</text>`,
        `<text x="${x}" y="146" text-anchor="middle" class="small">${esc(note)}</text>`,
      ];
    }),
  });
}

// Sits beside badge-open-to.svg, so it uses the same size, font and colors.
function followersBadge(count) {
  const value = fmt(count);
  const labelWidth = 61;
  // In 11px Verdana, digits are 7px wide and commas are 4px.
  const textWidth = [...value].reduce((sum, ch) => sum + (ch === "," ? 4 : 7), 0);
  const valueWidth = textWidth + 10;
  const width = labelWidth + valueWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-labelledby="title">
<title id="title">Followers: ${value}</title>
<g shape-rendering="crispEdges">
<rect width="${labelWidth}" height="20" fill="#1a1b27"/>
<rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${c.series}"/>
</g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" text-rendering="geometricPrecision">
<text x="31.5" y="14" textLength="51">Followers</text>
<text x="${n(labelWidth + valueWidth / 2 - 1)}" y="14" textLength="${textWidth}">${value}</text>
</g>
</svg>
`;
}

// ---------- Run ----------

const profile = await fetchProfile();
const repos = await fetchRepos();
const calendar = await fetchDays(profile.firstYear);

const stars = repos.reduce((sum, repo) => sum + repo.stargazerCount, 0);
const images = {
  "assets/stats.svg": statsCard({ ...profile, stars }),
  "assets/languages.svg": languagesCard(topLanguages(repos)),
  "assets/streak.svg": streakCard(streaks(calendar)),
  "assets/badge-followers.svg": followersBadge(profile.followers),
};

await mkdir("assets", { recursive: true });
for (const [path, svg] of Object.entries(images)) {
  await writeFile(path, svg);
  const summary = svg.match(/<desc[^>]*>([^<]*)/) ?? svg.match(/<title[^>]*>([^<]*)/);
  console.log(`Wrote ${path}: ${summary[1]}`);
}
