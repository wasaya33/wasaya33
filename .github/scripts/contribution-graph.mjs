// Draws assets/contribution-graph.svg, and a compact version for small screens,
// from GitHub's contribution calendar. Both are drawn before either file is
// written, and any bad response throws first, so a failed run leaves the last
// good images in place.
import { mkdir, writeFile } from "node:fs/promises";
import { fmt, github, isCount, login, plural } from "./shared.mjs";
import { card, cardWidth, n, palette, views } from "./theme.mjs";

const DAYS = 31;

const dayLabel = (time) =>
  new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// Keeps the daily totals narrow: 1,234 becomes 1.2K.
const shortCount = (v) =>
  v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

async function fetchCalendar() {
  const { user } = await github(
    `query Calendar($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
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

  if (days.length < DAYS) throw new Error(`Only ${days.length} days returned`);
  if (!days.every((d) => Number.isFinite(d.time) && isCount(d.count))) {
    throw new Error("Unexpected contribution data");
  }
  return days.slice(-DAYS);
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
function smoothCurve(points) {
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

  return points.slice(1).map((to, i) => {
    const from = points[i];
    const third = step(i) / 3;
    return {
      from,
      c1: { x: n(from.x + third), y: n(from.y + tangents[i] * third) },
      c2: { x: n(to.x - third), y: n(to.y - tangents[i + 1] * third) },
      to,
    };
  });
}

const curvePath = (curve) =>
  curve.reduce(
    (path, { c1, c2, to }) => `${path}C${c1.x},${c1.y} ${c2.x},${c2.y} ${to.x},${to.y}`,
    `M${curve[0].from.x},${curve[0].from.y}`,
  );

// Closely spaced points along the curve.
const curvePoints = (curve) =>
  curve.flatMap(({ from, c1, c2, to }) => {
    const count = Math.ceil(2 * Math.max(to.x - from.x, Math.abs(to.y - from.y)));
    return Array.from({ length: count }, (_, i) => {
      const t = i / count;
      const at = (axis) =>
        (1 - t) ** 3 * from[axis] +
        3 * (1 - t) ** 2 * t * c1[axis] +
        3 * (1 - t) * t ** 2 * c2[axis] +
        t ** 3 * to[axis];
      return { x: at("x"), y: at("y") };
    });
  });

const boxAround = ({ x, y }, r) => ({ left: x - r, right: x + r, top: y - r, bottom: y + r });
const overlap = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

// Finds a spot for each label near its dot. It tries places above and below the
// dot and keeps the one that covers the least. Other labels and the boxes in
// `blocked` matter most, then the dots, then the line. With nothing in the way,
// the label goes just above its dot.
function placeLabels(labels, { points, curve, blocked, area, size, radius }) {
  const line = curvePoints(curve);
  const dots = points.map((p) => boxAround(p, radius + 1));
  const taken = [...blocked];
  const digitHeight = size * 0.74;

  return labels.map((label) => {
    const { text, point } = label;
    const half = (text.length * size * 0.62) / 2;
    let best = null;
    for (let gap = 4; gap <= 28; gap += 3) {
      for (const below of [false, true]) {
        for (const shift of [0, -2, 2, -4, 4]) {
          const x = point.x + shift;
          const y = below ? point.y + radius + gap + digitHeight : point.y - radius - gap;
          const box = { left: x - half - 1, right: x + half + 1, top: y - digitHeight - 1, bottom: y + 1 };
          const outside =
            box.left < area.left || box.right > area.right || box.top < area.top || box.bottom > area.bottom;
          const clash = taken.reduce((sum, other) => sum + overlap(box, other), 0);
          const onDots = dots.reduce((sum, dot) => sum + overlap(box, dot), 0);
          const onLine = line.filter(
            (p) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom,
          ).length;
          const score =
            (outside ? 10_000 : 0) +
            (clash > 0 ? 1_000 + 100 * clash : 0) +
            10 * onDots +
            2 * onLine +
            3 * gap +
            Math.abs(shift) +
            (below ? 3 : 0);
          if (!best || score < best.score) best = { score, x, y, box };
        }
      }
    }
    taken.push(best.box);
    return { ...label, x: n(best.x), y: n(best.y) };
  });
}

function render(days, compact) {
  const total = days.reduce((sum, d) => sum + d.count, 0);
  const width = cardWidth(compact);
  const height = compact ? 326 : 348;

  const peakIndex = days.reduce((best, d, i) => (d.count > days[best].count ? i : best), 0);
  const peak = days[peakIndex];
  const last = days.at(-1);
  // Keep the peak below the top of the plot to leave room for its label.
  const reach = Math.max(peak.count * 1.2, 4);
  const step = tickStep(reach);
  const yMax = Math.ceil(reach / step) * step;

  // Longer numbers get wider margins.
  const axisSpace = 30 + 7 * fmt(yMax).length;
  const latestSpace = 34 + 12 * fmt(last.count).length;
  const plot = compact
    ? { left: Math.max(44, axisSpace), right: width - Math.max(62, latestSpace), top: 106, bottom: height - 46 }
    : { left: Math.max(58, axisSpace), right: width - Math.max(78, latestSpace), top: 104, bottom: height - 48 };

  const start = days[0].time;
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

  // Every day has its number. The compact card only has room for every other
  // one, counted back from the latest day.
  days.forEach(({ time }, i) => {
    if (compact && (days.length - 1 - i) % 2 === 1) return;
    const at = x(time);
    grid.push(
      `<path d="M${at} ${plot.top}V${plot.bottom}" stroke="${palette.icon}" stroke-opacity="0.05"/>`,
      `<path d="M${at} ${plot.bottom}v5" stroke="${palette.icon}" stroke-opacity="0.35"/>`,
      `<text x="${at}" y="${plot.bottom + 23}" text-anchor="middle" class="axis day">${new Date(time).getUTCDate()}</text>`,
    );
  });

  const points = days.map((d) => ({ x: x(d.time), y: y(d.count) }));
  const curve = smoothCurve(points);
  const line = curvePath(curve);
  const area = `${line}L${plot.right},${plot.bottom}L${plot.left},${plot.bottom}Z`;
  const stroke = (size) =>
    `<path d="${line}" fill="none" stroke="url(#line)" stroke-width="${size}" stroke-linejoin="round" stroke-linecap="round"/>`;

  const radius = compact ? 2 : 3;
  const marks = points.map(
    (p) => `<circle cx="${p.x}" cy="${p.y}" r="${radius}" fill="#fff" stroke="${palette.violet}" stroke-width="1.5"/>`,
  );
  // Where the daily totals can't go: the latest day's dot and the peak's label.
  const blocked = [boxAround(points.at(-1), 7)];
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

    blocked.push(
      { left: boxLeft, right: boxLeft + box.width, top, bottom },
      { left: tip - 7, right: tip + 7, top: bottom, bottom: bottom + 8 },
      boxAround({ x: px, y: py }, 10),
    );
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
      `<text x="${n(center)}" y="${n(top + 35)}" text-anchor="middle" class="small">${dayLabel(peak.time)}</text>`,
    );
  }
  const [lx, ly] = [x(last.time), y(last.count)];
  if (!hasPeak || peakIndex !== days.length - 1) {
    marks.push(
      `<circle cx="${lx}" cy="${ly}" r="11" fill="${palette.blue}" class="pulse"/>`,
      `<circle cx="${lx}" cy="${ly}" r="5" fill="${palette.blue}" stroke="${palette.base}" stroke-width="2"/>`,
    );
  }
  marks.push(
    `<text x="${lx + 18}" y="${n(ly + 2)}" class="figure latest">${fmt(last.count)}</text>`,
    `<text x="${lx + 18}" y="${n(ly + 17)}" class="small">${dayLabel(last.time)}</text>`,
  );

  // Every day shows its total. The peak and the latest day already have theirs.
  const valueSize = compact ? 9 : 11;
  const values = placeLabels(
    days
      .map(({ count }, i) => ({ text: shortCount(count), count, point: points[i] }))
      .filter((_, i) => i !== days.length - 1 && !(hasPeak && i === peakIndex)),
    {
      points,
      curve,
      blocked,
      area: { left: plot.left - 10, right: plot.right + 10, top: 64, bottom: plot.bottom },
      size: valueSize,
      radius,
    },
  );
  marks.push(
    ...values.map(
      (v) => `<text x="${v.x}" y="${v.y}" text-anchor="middle" class="value${v.count ? "" : " muted"}">${v.text}</text>`,
    ),
  );

  return card({
    compact,
    height,
    iconName: "pulse",
    heading: "Contribution activity",
    sub: `Daily, ${dayLabel(start)} – ${dayLabel(end)}`,
    title: "GitHub contribution activity",
    desc: `${plural(total, "contribution")} in the last ${DAYS} days. The line shows daily totals: the peak was ${fmt(peak.count)} on ${dayLabel(peak.time)}, and ${dayLabel(end)} has ${fmt(last.count)}.`,
    defs: [
      `<linearGradient id="line" gradientUnits="userSpaceOnUse" x1="${plot.left}" y1="0" x2="${plot.right}" y2="0"><stop stop-color="${palette.purple}"/><stop offset="0.5" stop-color="${palette.indigo}"/><stop offset="1" stop-color="${palette.blue}"/></linearGradient>`,
      `<linearGradient id="area" gradientUnits="userSpaceOnUse" x1="0" y1="${y(peak.count)}" x2="0" y2="${plot.bottom}"><stop stop-color="${palette.violet}" stop-opacity="0.6"/><stop offset="0.6" stop-color="#6366F1" stop-opacity="0.36"/><stop offset="1" stop-color="#6366F1" stop-opacity="0.04"/></linearGradient>`,
      `<linearGradient id="gridLine" gradientUnits="userSpaceOnUse" x1="${plot.left}" y1="0" x2="${plot.right}" y2="0"><stop stop-color="${palette.icon}" stop-opacity="0.16"/><stop offset="1" stop-color="${palette.icon}" stop-opacity="0.03"/></linearGradient>`,
      `<linearGradient id="drop" gradientUnits="userSpaceOnUse" x1="0" y1="${y(peak.count)}" x2="0" y2="${plot.bottom}"><stop stop-color="${palette.purple}" stop-opacity="0.9"/><stop offset="1" stop-color="${palette.purple}" stop-opacity="0"/></linearGradient>`,
      `<style>.axis { font-size: 12px; fill: ${palette.muted}; font-variant-numeric: tabular-nums; } .day { font-size: ${compact ? 10 : 12}px; } .value { font-size: ${valueSize}px; font-weight: 600; font-variant-numeric: tabular-nums; paint-order: stroke; stroke: ${palette.base}; stroke-width: 2.5px; stroke-linejoin: round; } .latest { font-size: 20px; } .total { font-size: 30px; }</style>`,
    ],
    body: [
      `<text x="${width - 20}" y="39" text-anchor="end" class="figure total accent">${fmt(total)}</text>`,
      `<text x="${width - 20}" y="56" text-anchor="end" class="small">${compact ? `in the last ${DAYS} days` : `contributions in the last ${DAYS} days`}</text>`,
      ...grid,
      `<path d="${area}" fill="url(#area)"/>`,
      `<g filter="url(#bloom)" opacity="0.7">${stroke(7)}</g>`,
      `<g filter="url(#glow)" opacity="0.8">${stroke(4)}</g>`,
      stroke(2.5),
      ...marks,
    ],
  });
}

const days = await fetchCalendar();
const images = views.map(({ compact, suffix }) => [
  `assets/contribution-graph${suffix}.svg`,
  render(days, compact),
]);
await mkdir("assets", { recursive: true });
for (const [path, svg] of images) {
  await writeFile(path, svg);
  console.log(`Wrote ${path}`);
}
