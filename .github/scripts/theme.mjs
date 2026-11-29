// The shared look of the analytics cards: colors, icons, layout and card frame.
//
// GitHub shows these files as images, so they can only use plain SVG and CSS.
// Web fonts, scripts, embedded images and hover effects won't work. Gradients
// and filters that touch straight lines use userSpaceOnUse, because a flat line
// has no height and the default units would make it disappear.

export const palette = {
  text: "#F5F3FF",
  muted: "#A9A6C8",
  icon: "#C4B5FD",
  purple: "#C084FC",
  violet: "#8B5CF6",
  indigo: "#818CF8",
  blue: "#38BDF8",
  base: "#0C0B18",
};

// Desktop: two 404px cards with a 16px gap, or one 824px card. GitHub's README
// column is 846px wide, or about 829px in a 1280px window with a scrollbar, so
// 824px always fits. Below 1280px the README switches to the compact cards:
// one column, up to 520px wide, drawn on a 380px canvas so text stays readable.
const GUTTER = 8;
const ROW_GAP = 10; // GitHub adds about 6px below each row of images.
const COMPACT = { width: 380, shownAt: 520 };

export const cardWidth = (compact, column) => {
  if (compact) return COMPACT.width;
  return column ? 404 : 824;
};

// Each image is drawn twice: "stats.svg" and "stats-compact.svg".
export const views = [
  { compact: false, suffix: "" },
  { compact: true, suffix: "-compact" },
];

export const n = (v) => Number(v.toFixed(1));
export const esc = (s) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// Drawn on a 24x24 grid.
const icons = {
  chart: `<path d="M5 20v-8M12 20V4M19 20v-5"/>`,
  calendar: `<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>`,
  code: `<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>`,
  pulse: `<path d="M3 12h4l3-8 4 16 3-8h4"/>`,
  flame: `<path d="M12 3c.6 3.6 5.5 5.6 5.5 11a5.5 5.5 0 0 1-11 0c0-2.2 1-3.8 2.3-5 .2 1.7.9 2.8 2 3.2C10.1 8.8 10.3 5.5 12 3z"/>`,
  sparkle: `<path d="M12 3l2 6.5 6.5 2.5-6.5 2.5L12 21l-2-6.5L3.5 12 10 9.5z"/>`,
  trophy: `<path d="M8 4h8v6a4 4 0 0 1-8 0zM8 5.5H4.5V7A3.5 3.5 0 0 0 8 10.5M16 5.5h3.5V7a3.5 3.5 0 0 1-3.5 3.5M12 14v6M8.5 20h7"/>`,
  star: `<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>`,
  pull: `<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V10a3 3 0 0 0-3-3h-3M14.5 4.5L12 7l2.5 2.5"/>`,
  issue: `<circle cx="12" cy="12" r="8.5"/><path stroke-width="3.5" d="M12 12h.01"/>`,
  fork: `<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M6 8.5V9a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3v-.5M12 12v3.5"/>`,
};

export const icon = (name, x, y, size) =>
  `<g transform="translate(${n(x)} ${n(y)}) scale(${size / 24})" fill="none" stroke="${palette.icon}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</g>`;

// A circular progress ring with a soft glow. `value` runs from 0 to 1.
export function ring({ x, y, r, width, value }) {
  const length = 2 * Math.PI * r;
  const circle = `cx="${n(x)}" cy="${n(y)}" r="${r}" fill="none"`;
  const arc = `<circle ${circle} stroke="url(#accent)" stroke-width="${width}" stroke-linecap="round" stroke-dasharray="${n(value * length)} ${n(length)}" transform="rotate(-90 ${n(x)} ${n(y)})"/>`;
  return [
    `<circle ${circle} stroke="${palette.violet}" stroke-opacity="0.18" stroke-width="${width}"/>`,
    // A zero-length dash with round ends would still draw a dot.
    ...(value > 0 ? [`<g filter="url(#glow)" opacity="0.85">${arc}</g>`, arc] : []),
  ];
}

// `column` is "left" or "right" for the two cards that share a row on desktop.
export function card({ compact, column, height, iconName, heading, sub, title = heading, desc, defs = [], body }) {
  const width = cardWidth(compact, column);
  const gutter = !compact && column ? GUTTER : 0;
  const left = column === "right" ? gutter : 0;
  const outer = { width: width + gutter, height: height + ROW_GAP };
  const scale = compact ? COMPACT.shownAt / COMPACT.width : 1;
  const auraX = Math.min(width * 0.75, 440);
  const auraY = Math.min(height * 0.95, 300);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(outer.width * scale)}" height="${n(outer.height * scale)}" viewBox="${left ? -left : 0} 0 ${outer.width} ${outer.height}" role="img" aria-labelledby="title desc">
<title id="title">${esc(title)}</title>
<desc id="desc">${esc(desc)}</desc>
<style>
text { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; font-size: 13px; fill: ${palette.text}; }
.heading { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
.muted { fill: ${palette.muted}; }
.sub { font-size: 12px; fill: ${palette.muted}; }
.small { font-size: 11px; fill: ${palette.muted}; }
.strong { font-weight: 600; }
.figure { font-weight: 700; letter-spacing: -0.03em; }
.accent { fill: url(#accent); }
.pulse { opacity: 0.35; }
@media (prefers-reduced-motion: no-preference) {
  .pulse { animation: pulse 3s ease-in-out infinite; }
}
@keyframes pulse { 50% { opacity: 0.08; } }
</style>
<defs>
<linearGradient id="surface" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#141126"/><stop offset="0.45" stop-color="${palette.base}"/><stop offset="1" stop-color="#080811"/></linearGradient>
<linearGradient id="edge" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#A78BFA" stop-opacity="0.8"/><stop offset="0.4" stop-color="#6366F1" stop-opacity="0.22"/><stop offset="0.7" stop-color="#6366F1" stop-opacity="0.18"/><stop offset="1" stop-color="${palette.blue}" stop-opacity="0.65"/></linearGradient>
<linearGradient id="accent"><stop stop-color="${palette.purple}"/><stop offset="0.5" stop-color="${palette.indigo}"/><stop offset="1" stop-color="${palette.blue}"/></linearGradient>
<linearGradient id="shine" gradientUnits="userSpaceOnUse" x1="24" y1="0" x2="${n(width * 0.7)}" y2="0"><stop stop-color="#fff" stop-opacity="0"/><stop offset="0.4" stop-color="#E9D5FF" stop-opacity="0.75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<radialGradient id="violetAura"><stop stop-color="#7C3AED" stop-opacity="0.32"/><stop offset="0.5" stop-color="#7C3AED" stop-opacity="0.1"/><stop offset="1" stop-color="#7C3AED" stop-opacity="0"/></radialGradient>
<radialGradient id="blueAura"><stop stop-color="#2563EB" stop-opacity="0.27"/><stop offset="0.5" stop-color="#2563EB" stop-opacity="0.09"/><stop offset="1" stop-color="#2563EB" stop-opacity="0"/></radialGradient>
<pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="0.8" fill="${palette.icon}" fill-opacity="0.16"/></pattern>
<linearGradient id="dotFade" x1="1" y1="0" x2="0.35" y2="1"><stop stop-color="#fff"/><stop offset="0.6" stop-color="#fff" stop-opacity="0"/></linearGradient>
<mask id="dotMask"><rect width="${width}" height="${height}" fill="url(#dotFade)"/></mask>
<clipPath id="clip"><rect width="${width}" height="${height}" rx="18"/></clipPath>
<filter id="glow" filterUnits="userSpaceOnUse" x="-40" y="-40" width="${width + 80}" height="${height + 80}"><feGaussianBlur stdDeviation="5"/></filter>
<filter id="bloom" filterUnits="userSpaceOnUse" x="-60" y="-60" width="${width + 120}" height="${height + 120}"><feGaussianBlur stdDeviation="14"/></filter>
${defs.join("\n")}
</defs>
<g clip-path="url(#clip)">
<rect width="${width}" height="${height}" fill="url(#surface)"/>
<ellipse cx="${n(width * 0.08)}" cy="0" rx="${n(auraX)}" ry="${n(auraY)}" fill="url(#violetAura)"/>
<ellipse cx="${width}" cy="${height}" rx="${n(auraX)}" ry="${n(auraY)}" fill="url(#blueAura)"/>
<rect width="${width}" height="${height}" fill="url(#dots)" mask="url(#dotMask)"/>
</g>
<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="17.5" fill="none" stroke="url(#edge)"/>
<path d="M24 0.5H${n(width * 0.7)}" stroke="url(#shine)"/>
<rect x="20" y="18" width="36" height="36" rx="11" fill="url(#accent)" fill-opacity="0.16"/>
<rect x="20.5" y="18.5" width="35" height="35" rx="10.5" fill="none" stroke="url(#accent)" stroke-opacity="0.5"/>
${icon(iconName, 28.5, 26.5, 19)}
<text x="68" y="33" class="heading">${esc(heading)}</text>
<text x="68" y="51" class="sub">${esc(sub)}</text>
${body.join("\n")}
</svg>
`;
}
