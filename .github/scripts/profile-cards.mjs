// Draws the stats, languages and streak cards and the followers badge in
// assets/ from GitHub data. Each card also has a compact version for small
// screens. All of them are built before any file is written,
// so a failed run leaves the last good images in place. Only public repos,
// pull requests and issues count.
import { mkdir, writeFile } from "node:fs/promises";
import { fmt, github, isCount, login, plural } from "./shared.mjs";
import { card, cardWidth, esc, icon, n, palette, ring, views } from "./theme.mjs";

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

function statsCard(stats, compact) {
  const column = "left";
  const width = cardWidth(compact, column);
  const rows = [
    ["Stars earned", stats.stars],
    ["Commits (last year)", stats.commits],
    ["Pull requests", stats.prs],
    ["Issues", stats.issues],
    ["Contributed to (last year)", stats.contributedTo],
  ];
  const { score, level } = grade(stats);
  const dial = { x: width - 86, y: 112 };

  const tile = { gap: 10, height: 46, top: 178 };
  const tileWidth = (width - 40 - tile.gap) / 2;
  const tiles = [
    ["star", stats.stars, "Stars earned"],
    ["pull", stats.prs, "Pull requests"],
    ["issue", stats.issues, "Issues"],
    ["fork", stats.contributedTo, "Contributed to (1 yr)"],
  ].flatMap(([name, value, label], i) => {
    const x = 20 + (i % 2) * (tileWidth + tile.gap);
    const y = tile.top + Math.floor(i / 2) * (tile.height + tile.gap);
    return [
      `<rect x="${n(x)}" y="${y}" width="${n(tileWidth)}" height="${tile.height}" rx="12" fill="${palette.icon}" fill-opacity="0.06"/>`,
      `<rect x="${n(x + 0.5)}" y="${y + 0.5}" width="${n(tileWidth - 1)}" height="${tile.height - 1}" rx="11.5" fill="none" stroke="${palette.icon}" stroke-opacity="0.14"/>`,
      icon(name, x + 12, y + 14, 18),
      `<text x="${n(x + 42)}" y="${y + 21}" class="figure count">${fmt(value)}</text>`,
      `<text x="${n(x + 42)}" y="${y + 37}" class="small">${esc(label)}</text>`,
    ];
  });

  return card({
    compact,
    column,
    height: 298,
    iconName: "chart",
    heading: "GitHub stats",
    sub: `@${login}`,
    desc: `${rows.map(([label, value]) => `${label}: ${fmt(value)}`).join(". ")}. Grade: ${level}.`,
    defs: [
      `<style>.hero { font-size: 58px; } .count { font-size: 17px; letter-spacing: -0.01em; } .grade { font-size: 32px; }</style>`,
    ],
    body: [
      `<text x="20" y="126" class="figure hero accent" filter="url(#glow)" opacity="0.55" aria-hidden="true">${fmt(stats.commits)}</text>`,
      `<text x="20" y="126" class="figure hero accent">${fmt(stats.commits)}</text>`,
      `<text x="21" y="151" class="muted">Commits in the last year</text>`,
      `<circle cx="${dial.x}" cy="${dial.y}" r="56" fill="none" stroke="${palette.icon}" stroke-opacity="0.3" stroke-dasharray="1 6.33"/>`,
      ...ring({ ...dial, r: 45, width: 9, value: score }),
      `<text x="${dial.x}" y="${dial.y + 7}" text-anchor="middle" class="figure grade">${level}</text>`,
      `<text x="${dial.x}" y="${dial.y + 24}" text-anchor="middle" class="small">Grade</text>`,
      ...tiles,
    ],
  });
}

function languagesCard(languages, compact) {
  const column = "right";
  const track = { x: 20, width: cardWidth(compact, column) - 40, height: 8 };
  const percent = (share) => (share < 0.0005 ? "<0.1%" : `${(share * 100).toFixed(1)}%`);

  const body = languages.flatMap(({ name, share }, i) => {
    const y = 86 + i * 35;
    // The full track is 100%. The small minimum keeps tiny shares visible.
    const w = Math.max(4, n(share * track.width));
    const bar = `x="${track.x}" y="${y + 8}" height="${track.height}"`;
    const fill = `${bar} rx="${n(Math.min(4, w / 2))}" width="${w}" fill="url(#accent)"`;
    const label = name.length > 28 ? `${name.slice(0, 27)}…` : name;
    return [
      `<text x="${track.x}" y="${y}" class="strong">${esc(label)}</text>`,
      `<text x="${track.x + track.width}" y="${y}" text-anchor="end" class="strong share">${esc(percent(share))}</text>`,
      `<rect ${bar} rx="4" width="${track.width}" fill="${palette.icon}" fill-opacity="0.1"/>`,
      `<rect ${fill} filter="url(#glow)" opacity="0.6"/>`,
      `<rect ${fill}/>`,
    ];
  });

  return card({
    compact,
    column,
    height: 298,
    iconName: "code",
    heading: "Most used languages",
    sub: "By code size in public repositories",
    desc: languages.length
      ? `Share of code in public repositories: ${languages.map((l) => `${l.name} ${percent(l.share)}`).join(", ")}.`
      : "No code in public repositories yet.",
    defs: [`<style>.share { font-variant-numeric: tabular-nums; }</style>`],
    body: body.length ? body : [`<text x="20" y="92" class="muted">No public code yet</text>`],
  });
}

function streakCard({ total, first, current, longest, thisYear }, compact) {
  const width = cardWidth(compact);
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
    { iconName: "sparkle", label: "Total contributions", value: total, note: first ? `Since ${day(first, true)}` : "None yet" },
    { iconName: "flame", label: "Current streak", value: current?.length ?? 0, unit: "day", note: current ? range(current) : "No active streak", featured: true },
    { iconName: "trophy", label: "Longest streak", value: longest?.length ?? 0, unit: "day", note: range(longest) },
  ];

  // Side by side on desktop, stacked on small screens.
  const top = 74;
  const block = compact ? { width, height: 96 } : { width: width / columns.length, height: 112 };
  const featuredX = n((compact ? 0 : block.width) + 98);
  const height = top + block.height * (compact ? columns.length : 1) + (compact ? 6 : 10);

  return card({
    compact,
    height,
    iconName: "calendar",
    heading: "Contribution streak",
    sub: "Days in a row with a contribution",
    desc: columns
      .map((col) => `${col.label}: ${col.unit ? plural(col.value, col.unit) : fmt(col.value)} (${col.note})`)
      .join(". ") + ".",
    defs: [
      `<linearGradient id="dividerV" gradientUnits="userSpaceOnUse" x1="0" y1="${top}" x2="0" y2="${height - 10}"><stop stop-color="${palette.icon}" stop-opacity="0"/><stop offset="0.5" stop-color="${palette.icon}" stop-opacity="0.5"/><stop offset="1" stop-color="${palette.icon}" stop-opacity="0"/></linearGradient>`,
      `<linearGradient id="dividerH" gradientUnits="userSpaceOnUse" x1="20" y1="0" x2="${width - 20}" y2="0"><stop stop-color="${palette.icon}" stop-opacity="0"/><stop offset="0.5" stop-color="${palette.icon}" stop-opacity="0.5"/><stop offset="1" stop-color="${palette.icon}" stop-opacity="0"/></linearGradient>`,
      // Sized to the digits, so the word "days" doesn't use up the gradient.
      `<linearGradient id="featured" gradientUnits="userSpaceOnUse" x1="${featuredX}" y1="0" x2="${featuredX + 25 * fmt(current?.length ?? 0).length}" y2="0"><stop stop-color="${palette.purple}"/><stop offset="0.5" stop-color="${palette.indigo}"/><stop offset="1" stop-color="${palette.blue}"/></linearGradient>`,
      `<style>.days { font-size: 44px; } .featured { fill: url(#featured); } .unit { font-size: 15px; font-weight: 500; letter-spacing: 0; fill: ${palette.muted}; } .label { font-size: 14px; }</style>`,
    ],
    body: columns.flatMap(({ iconName, label, value, unit, note, featured }, i) => {
      const x = compact ? 0 : block.width * i;
      const y = compact ? top + block.height * i : top;
      const badge = { x: x + 52, y: y + 50, r: 30 };
      const textX = n(x + 98);
      const unitText = unit ? `<tspan dx="7" class="unit">${value === 1 ? unit : `${unit}s`}</tspan>` : "";
      const divider = compact
        ? `<path d="M20 ${y}H${width - 20}" stroke="url(#dividerH)"/>`
        : `<path d="M${n(x)} ${top}V${height - 10}" stroke="url(#dividerV)"/>`;

      return [
        ...(featured
          ? [`<ellipse cx="${n(x + block.width / 2)}" cy="${n(y + block.height / 2)}" rx="${n(block.width / 2)}" ry="${n(block.height * 0.62)}" fill="url(#violetAura)"/>`]
          : []),
        ...(i > 0 ? [divider] : []),
        `<circle cx="${n(badge.x)}" cy="${badge.y}" r="${badge.r}" fill="${palette.violet}" fill-opacity="${featured ? 0.22 : 0.1}"/>`,
        ...(featured
          ? ring({ ...badge, width: 3, value: 1 })
          : [`<circle cx="${n(badge.x)}" cy="${badge.y}" r="${badge.r - 0.5}" fill="none" stroke="${palette.icon}" stroke-opacity="0.25"/>`]),
        icon(iconName, badge.x - 13, badge.y - 13, 26),
        ...(featured
          ? [`<text x="${textX}" y="${y + 46}" class="figure days featured" filter="url(#glow)" opacity="0.6" aria-hidden="true">${fmt(value)}</text>`]
          : []),
        `<text x="${textX}" y="${y + 46}" class="figure days${featured ? " featured" : ""}">${fmt(value)}${unitText}</text>`,
        `<text x="${textX}" y="${y + 69}" class="strong label">${label}</text>`,
        `<text x="${textX}" y="${y + 87}" class="sub">${esc(note)}</text>`,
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
<rect x="${labelWidth}" width="${valueWidth}" height="20" fill="#6366F1"/>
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
const languages = topLanguages(repos);
const streak = streaks(calendar);
const images = { "assets/badge-followers.svg": followersBadge(profile.followers) };
for (const { compact, suffix } of views) {
  images[`assets/stats${suffix}.svg`] = statsCard({ ...profile, stars }, compact);
  images[`assets/languages${suffix}.svg`] = languagesCard(languages, compact);
  images[`assets/streak${suffix}.svg`] = streakCard(streak, compact);
}

await mkdir("assets", { recursive: true });
for (const [path, svg] of Object.entries(images)) {
  await writeFile(path, svg);
  const summary = svg.match(/<desc[^>]*>([^<]*)/) ?? svg.match(/<title[^>]*>([^<]*)/);
  console.log(`Wrote ${path}: ${summary[1]}`);
}
