// Draws assets/contribution-graph.svg, and a compact version for small screens,
// from GitHub's contribution calendar. Both are drawn before either file is
// written, and any bad response throws first, so a failed run leaves the last
// good images in place.
import { mkdir, writeFile } from "node:fs/promises";
import { fmt, github, isCount, login, plural } from "./shared.mjs";
import { card, cardWidth, n, palette, views } from "./theme.mjs";

const WEEKS = 52;
const DAY = 86_400_000;

async function fetchCalendar() {
  const { user } = await github(
    `query Calendar($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks { contributionDays { date contributionCount } }
          }
        }
      }
    }`,
    { login },
  );
  const calendar = user.contributionsCollection.contributionCalendar;

  const days = calendar.weeks
    .flatMap((week) => week.contributionDays)
    .map((d) => ({ time: Date.parse(`${d.date}T00:00:00Z`), count: d.contributionCount }))
    .sort((a, b) => a.time - b.time);

  if (days.length < WEEKS * 7) throw new Error(`Only ${days.length} days returned`);
  const valid = (d) => Number.isFinite(d.time) && isCount(d.count);
  if (!days.every(valid) || !isCount(calendar.totalContributions)) {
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
    return {
      start: block[0].time,
      time: block.at(-1).time,
      count: block.reduce((sum, d) => sum + d.count, 0),
    };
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

// A smooth curve through every point (monotone cubic, Fritsch-Carlson). Between
// two points it never goes above the higher one or below the lower one, so it
// can't show a peak that didn't happen or dip below zero.
function smoothPath(points) {
  const last = points.length - 1;
  const step = (i) => points[i + 1].x - points[i].x;
  const slope = (i) => (points[i + 1].y - points[i].y) / step(i);
  const tangents = points.map((_, i) => {
    if (i === 0 || i === last) return 0;
    const [before, after] = [slope(i - 1), slope(i)];
    if (before * after <= 0) return 0;
    const [h0, h1] = [step(i - 1), step(i)];
    return (3 * (h0 + h1)) / ((2 * h1 + h0) / before + (h1 + 2 * h0) / after);
  });

  return points.slice(1).reduce((path, to, i) => {
    const from = points[i];
    const third = step(i) / 3;
    const c1 = `${n(from.x + third)},${n(from.y + tangents[i] * third)}`;
    const c2 = `${n(to.x - third)},${n(to.y - tangents[i + 1] * third)}`;
    return `${path}C${c1} ${c2} ${to.x},${to.y}`;
  }, `M${points[0].x},${points[0].y}`);
}

function render({ total, days }, compact) {
  const weeks = toWeeks(days);
  const width = cardWidth(compact);
  const height = compact ? 326 : 348;

  const peakIndex = weeks.reduce((best, w, i) => (w.count > weeks[best].count ? i : best), 0);
  const peak = weeks[peakIndex];
  const last = weeks.at(-1);
  // Keep the peak below the top of the plot to leave room for its label.
  const reach = Math.max(peak.count * 1.2, 4);
  const step = tickStep(reach);
  const yMax = Math.ceil(reach / step) * step;

  // Longer numbers get wider margins.
  const axisSpace = 30 + 7 * fmt(yMax).length;
  const latestSpace = 34 + 12 * fmt(last.count).length;
  const plot = compact
    ? { left: Math.max(44, axisSpace), right: width - Math.max(62, latestSpace), top: 106, bottom: height - 46 }
    : { left: Math.max(58, axisSpace), right: width - Math.max(94, latestSpace), top: 104, bottom: height - 48 };

  const start = weeks[0].time;
  const end = last.time;
  const x = (t) => n(plot.left + ((t - start) / (end - start)) * (plot.right - plot.left));
  const y = (v) => n(plot.bottom - (v / yMax) * (plot.bottom - plot.top));

  const grid = [];
  for (let v = 0; v <= yMax; v += step) {
    const stroke = v === 0 ? `stroke="${palette.icon}" stroke-opacity="0.28"` : `stroke="url(#gridLine)"`;
    grid.push(
      `<path d="M${plot.left} ${y(v)}H${plot.right}" ${stroke}/>`,
      `<text x="${plot.left - 14}" y="${n(y(v) + 4)}" text-anchor="end" class="axis">${fmt(v)}</text>`,
    );
  }

  const first = new Date(start);
  for (let m = 1; m <= 12; m++) {
    const date = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + m, 1));
    if (date.getTime() > end - 4 * DAY) break;
    // Compact labels are every other month, and always include January.
    if (compact && date.getUTCMonth() % 2 === 1) continue;
    const name = date.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    const label = date.getUTCMonth() === 0 ? `${name} ${date.getUTCFullYear()}` : name;
    const at = x(date.getTime());
    grid.push(
      `<path d="M${at} ${plot.top}V${plot.bottom}" stroke="${palette.icon}" stroke-opacity="0.05"/>`,
      `<path d="M${at} ${plot.bottom}v5" stroke="${palette.icon}" stroke-opacity="0.35"/>`,
      `<text x="${at}" y="${plot.bottom + 23}" text-anchor="middle" class="axis">${label}</text>`,
    );
  }

  const points = weeks.map((w) => ({ x: x(w.time), y: y(w.count) }));
  const line = smoothPath(points);
  const area = `${line}L${plot.right},${plot.bottom}L${plot.left},${plot.bottom}Z`;
  const stroke = (size) =>
    `<path d="${line}" fill="none" stroke="url(#line)" stroke-width="${size}" stroke-linejoin="round" stroke-linecap="round"/>`;

  const marks = [];
  const hasPeak = peak.count > 0;
  if (hasPeak) {
    const [px, py] = [x(peak.time), y(peak.count)];
    const box = { width: 116, height: 44 };
    const half = box.width / 2;
    // Stay clear of the axis numbers on the left and the card edge on the right.
    const center = Math.max(plot.left - 8 + half, Math.min(width - 16 - half, px));
    // The pointer stays on the straight part of the label's bottom edge.
    const tip = n(Math.max(center - half + 18, Math.min(center + half - 18, px)));
    const bottom = n(py - 20);
    const top = n(bottom - box.height);
    const boxLeft = n(center - half);
    const day = (t) =>
      new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

    marks.push(
      `<path d="M${px} ${py}V${plot.bottom}" stroke="url(#drop)" stroke-width="1.5"/>`,
      `<circle cx="${px}" cy="${py}" r="16" fill="${palette.violet}" fill-opacity="0.6" filter="url(#glow)"/>`,
      `<circle cx="${px}" cy="${py}" r="10" fill="${palette.violet}" fill-opacity="0.25" stroke="${palette.purple}" stroke-opacity="0.6"/>`,
      `<circle cx="${px}" cy="${py}" r="5" fill="#fff" stroke="${palette.violet}" stroke-width="2.5"/>`,
      `<rect x="${boxLeft}" y="${top}" width="${box.width}" height="${box.height}" rx="12" fill="${palette.violet}" fill-opacity="0.45" filter="url(#glow)"/>`,
      `<path d="M${n(tip - 7)} ${n(bottom - 1)}h14l-7 8z" fill="#1E1840"/>`,
      `<rect x="${boxLeft}" y="${top}" width="${box.width}" height="${box.height}" rx="12" fill="#1E1840"/>`,
      `<rect x="${n(boxLeft + 0.5)}" y="${n(top + 0.5)}" width="${box.width - 1}" height="${box.height - 1}" rx="11.5" fill="none" stroke="url(#accent)" stroke-opacity="0.8"/>`,
      `<text x="${n(center)}" y="${n(top + 19)}" text-anchor="middle" class="strong">Peak ${fmt(peak.count)}</text>`,
      `<text x="${n(center)}" y="${n(top + 35)}" text-anchor="middle" class="small">${day(peak.start)} – ${day(peak.time)}</text>`,
    );
  }
  const [lx, ly] = [x(last.time), y(last.count)];
  if (!hasPeak || peakIndex !== weeks.length - 1) {
    marks.push(
      `<circle cx="${lx}" cy="${ly}" r="11" fill="${palette.blue}" class="pulse"/>`,
      `<circle cx="${lx}" cy="${ly}" r="5" fill="${palette.blue}" stroke="${palette.base}" stroke-width="2"/>`,
    );
  }
  marks.push(
    `<text x="${lx + 18}" y="${n(ly + 2)}" class="figure latest">${fmt(last.count)}</text>`,
    `<text x="${lx + 18}" y="${n(ly + 17)}" class="small">${compact ? "7 days" : "last 7 days"}</text>`,
  );

  return card({
    compact,
    height,
    iconName: "pulse",
    heading: "Contribution activity",
    sub: "7-day totals, last 52 weeks",
    title: "GitHub contribution activity",
    desc: `${plural(total, "contribution")} in the last year. The line shows 7-day totals: the peak was ${fmt(peak.count)} and the latest is ${fmt(last.count)}.`,
    defs: [
      `<linearGradient id="line" gradientUnits="userSpaceOnUse" x1="${plot.left}" y1="0" x2="${plot.right}" y2="0"><stop stop-color="${palette.purple}"/><stop offset="0.5" stop-color="${palette.indigo}"/><stop offset="1" stop-color="${palette.blue}"/></linearGradient>`,
      `<linearGradient id="area" gradientUnits="userSpaceOnUse" x1="0" y1="${y(peak.count)}" x2="0" y2="${plot.bottom}"><stop stop-color="${palette.violet}" stop-opacity="0.6"/><stop offset="0.6" stop-color="#6366F1" stop-opacity="0.36"/><stop offset="1" stop-color="#6366F1" stop-opacity="0.04"/></linearGradient>`,
      `<linearGradient id="gridLine" gradientUnits="userSpaceOnUse" x1="${plot.left}" y1="0" x2="${plot.right}" y2="0"><stop stop-color="${palette.icon}" stop-opacity="0.16"/><stop offset="1" stop-color="${palette.icon}" stop-opacity="0.03"/></linearGradient>`,
      `<linearGradient id="drop" gradientUnits="userSpaceOnUse" x1="0" y1="${y(peak.count)}" x2="0" y2="${plot.bottom}"><stop stop-color="${palette.purple}" stop-opacity="0.9"/><stop offset="1" stop-color="${palette.purple}" stop-opacity="0"/></linearGradient>`,
      `<style>.axis { font-size: 12px; fill: ${palette.muted}; font-variant-numeric: tabular-nums; } .latest { font-size: 20px; } .total { font-size: 30px; }</style>`,
    ],
    body: [
      `<text x="${width - 20}" y="39" text-anchor="end" class="figure total accent">${fmt(total)}</text>`,
      `<text x="${width - 20}" y="56" text-anchor="end" class="small">${compact ? "in the last year" : "contributions in the last year"}</text>`,
      ...grid,
      `<path d="${area}" fill="url(#area)"/>`,
      `<g filter="url(#bloom)" opacity="0.7">${stroke(7)}</g>`,
      `<g filter="url(#glow)" opacity="0.8">${stroke(4)}</g>`,
      stroke(2.5),
      ...marks,
    ],
  });
}

const calendar = await fetchCalendar();
const images = views.map(({ compact, suffix }) => [
  `assets/contribution-graph${suffix}.svg`,
  render(calendar, compact),
]);
await mkdir("assets", { recursive: true });
for (const [path, svg] of images) {
  await writeFile(path, svg);
  console.log(`Wrote ${path} (${calendar.total} contributions)`);
}
