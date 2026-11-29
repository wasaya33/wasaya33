// Draws assets/contribution-graph.svg from GitHub's contribution calendar.
// Uses only Node built-ins. Any bad response throws before the file is written,
// so a failed run leaves the last good image in place.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const OUT = "assets/contribution-graph.svg";
const WEEKS = 52;
const DAY = 86_400_000;

const { GITHUB_TOKEN, GRAPH_USER } = process.env;
if (!GITHUB_TOKEN || !GRAPH_USER) {
  throw new Error("GITHUB_TOKEN and GRAPH_USER must be set");
}

async function fetchCalendar() {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "contribution-graph",
    },
    body: JSON.stringify({
      query: `query ($login: String!) {
        user(login: $login) {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              weeks { contributionDays { date contributionCount } }
            }
          }
        }
      }`,
      variables: { login: GRAPH_USER },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);

  const body = await res.json();
  if (body.errors?.length) {
    throw new Error(`GitHub API error: ${body.errors.map((e) => e.message).join("; ")}`);
  }
  const calendar = body.data?.user?.contributionsCollection?.contributionCalendar;
  if (!calendar) throw new Error(`No contribution calendar for ${GRAPH_USER}`);

  const days = calendar.weeks
    .flatMap((week) => week.contributionDays)
    .map((d) => ({ time: Date.parse(`${d.date}T00:00:00Z`), count: d.contributionCount }))
    .sort((a, b) => a.time - b.time);

  if (days.length < WEEKS * 7) throw new Error(`Only ${days.length} days returned`);
  const valid = (d) => Number.isFinite(d.time) && Number.isInteger(d.count) && d.count >= 0;
  if (!days.every(valid) || !Number.isInteger(calendar.totalContributions)) {
    throw new Error("Unexpected contribution data");
  }
  return { total: calendar.totalContributions, days };
}

// Complete 7-day blocks counted back from the latest day. Calendar weeks would
// end on a partial week and draw a drop that isn't real.
function toWeeks(days) {
  const recent = days.slice(-WEEKS * 7);
  return Array.from({ length: WEEKS }, (_, i) => {
    const block = recent.slice(i * 7, i * 7 + 7);
    return { time: block.at(-1).time, count: block.reduce((sum, d) => sum + d.count, 0) };
  });
}

// Smallest round step that covers `max` in at most four intervals.
function tickStep(max) {
  for (let scale = 1; ; scale *= 10) {
    for (const base of [1, 2, 5]) {
      if (base * scale * 4 >= max) return base * scale;
    }
  }
}

function render({ total, days }) {
  const weeks = toWeeks(days);
  const W = 846;
  const H = 280;
  const plot = { left: 52, right: W - 60, top: 96, bottom: H - 44 };
  const c = {
    surface: "#0d1117",
    grid: "#21262d",
    text: "#e6edf3",
    muted: "#9198a1",
    series: "#6366F1",
  };

  const peakIndex = weeks.reduce((best, w, i) => (w.count > weeks[best].count ? i : best), 0);
  const peak = weeks[peakIndex];
  const last = weeks.at(-1);
  const step = tickStep(Math.max(peak.count, 4));
  const yMax = Math.ceil(Math.max(peak.count, 4) / step) * step;

  const start = weeks[0].time;
  const end = last.time;
  const n = (v) => Number(v.toFixed(1));
  const x = (t) => n(plot.left + ((t - start) / (end - start)) * (plot.right - plot.left));
  const y = (v) => n(plot.bottom - (v / yMax) * (plot.bottom - plot.top));
  const fmt = (v) => v.toLocaleString("en-US");
  const plural = (v) => `${fmt(v)} contribution${v === 1 ? "" : "s"}`;

  const grid = [];
  for (let v = 0; v <= yMax; v += step) {
    grid.push(
      `<line x1="${plot.left}" x2="${plot.right}" y1="${y(v)}" y2="${y(v)}" stroke="${c.grid}"/>`,
      `<text x="${plot.left - 12}" y="${n(y(v) + 4.5)}" text-anchor="end" class="axis">${fmt(v)}</text>`,
    );
  }

  const months = [];
  const first = new Date(start);
  for (let m = 1; m <= 12; m++) {
    const date = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + m, 1));
    if (date.getTime() > end - 4 * DAY) break;
    const name = date.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    const label = date.getUTCMonth() === 0 ? `${name} ${date.getUTCFullYear()}` : name;
    months.push(
      `<text x="${x(date.getTime())}" y="${plot.bottom + 26}" text-anchor="middle" class="axis">${label}</text>`,
    );
  }

  const points = weeks.map((w) => `${x(w.time)},${y(w.count)}`);
  const line = `M${points.join("L")}`;
  const area = `${line}L${x(end)},${plot.bottom}L${x(start)},${plot.bottom}Z`;
  const dot = (w) =>
    `<circle cx="${x(w.time)}" cy="${y(w.count)}" r="4.5" fill="${c.series}" stroke="${c.surface}" stroke-width="2"/>`;

  const marks = [dot(last)];
  if (peak.count > 0 && peakIndex !== weeks.length - 1) {
    const px = Math.max(plot.left + 30, Math.min(plot.right - 30, x(peak.time)));
    marks.push(
      dot(peak),
      `<text x="${px}" y="${n(y(peak.count) - 13)}" text-anchor="middle" class="value">Peak ${fmt(peak.count)}</text>`,
    );
  }
  marks.push(
    `<text x="${plot.right + 12}" y="${n(y(last.count) + 5)}" class="value">${fmt(last.count)}</text>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="title desc">
<title id="title">GitHub contribution activity</title>
<desc id="desc">${plural(total)} in the last year. The line shows 7-day totals: the peak was ${fmt(peak.count)} and the latest is ${fmt(last.count)}.</desc>
<style>
text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${c.text}; }
.heading { font-size: 18px; font-weight: 600; }
.sub { font-size: 14px; fill: ${c.muted}; }
.axis { font-size: 13px; fill: ${c.muted}; font-variant-numeric: tabular-nums; }
.value { font-size: 14px; font-weight: 600; }
</style>
<rect width="${W}" height="${H}" rx="6" fill="${c.surface}"/>
<text x="24" y="36" class="heading">Contribution activity</text>
<text x="24" y="60" class="sub">${plural(total)} in the last year · 7-day totals</text>
${grid.join("\n")}
${months.join("\n")}
<path d="${area}" fill="${c.series}" fill-opacity="0.1"/>
<path d="${line}" fill="none" stroke="${c.series}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
${marks.join("\n")}
</svg>
`;
}

const calendar = await fetchCalendar();
const svg = render(calendar);
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, svg);
console.log(`Wrote ${OUT} (${calendar.total} contributions)`);
