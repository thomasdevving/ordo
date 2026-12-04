// The picture a shared combo unfurls as: a dark bet slip with the game, the
// picks and the price, drawn as SVG so it needs no image service.

export interface CardInput {
  game: string;
  category: string;
  picks: string[];
  /** Decimal odds, e.g. 4.12. */
  odds: number | null;
  /** Implied chance, 0..1. */
  chance: number | null;
  /** "Closes Sat 5 Dec, 20:00" or "Closed". */
  when: string;
}

const W = 800;
const FONT = "Manrope, Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif";

export function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** Cut a line to roughly `max` characters on a word boundary. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,·+-]+$/, "") + "…";
}

const DEFS = `<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#17143b"/>
    <stop offset="1" stop-color="#0d0b26"/>
  </linearGradient>
  <linearGradient id="glow" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#a58bff"/>
    <stop offset="1" stop-color="#6a2cf5"/>
  </linearGradient>
  <linearGradient id="mark" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#a58bff"/>
    <stop offset="1" stop-color="#6a2cf5"/>
  </linearGradient>
  <radialGradient id="halo" cx="0.85" cy="0.05" r="0.7">
    <stop offset="0" stop-color="#7449ff" stop-opacity="0.42"/>
    <stop offset="1" stop-color="#7449ff" stop-opacity="0"/>
  </radialGradient>
</defs>`;

const LOGO = `<g transform="scale(1.0625)">
    <rect width="32" height="32" rx="9" fill="url(#mark)"/>
    <path d="M8 9.5h6.5M8 16h9M8 22.5h6.5" stroke="#fff" stroke-opacity=".55" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M14.5 9.5 21 16l-6.5 6.5M17 16h4" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <circle cx="23.5" cy="16" r="2.6" fill="#fff"/>
  </g>
  <text x="48" y="26" font-size="24" font-weight="800" letter-spacing="0.5" fill="#f4f2ff">Predictorial</text>`;

function pickRows(picks: string[], top: number, width: number, max: number, chars: number): string {
  const shown = picks.slice(0, max);
  const more = picks.length - shown.length;
  const rowH = 74;
  const rows = shown
    .map(
      (p, i) => `<g transform="translate(64 ${top + i * rowH})">
  <rect width="${width}" height="60" rx="14" fill="#211d4d"/>
  <circle cx="30" cy="30" r="9" fill="none" stroke="#a586ff" stroke-width="3"/>
  <circle cx="30" cy="30" r="3.5" fill="#a586ff"/>
  <text x="56" y="39" font-size="25" font-weight="600" fill="#f4f2ff">${escapeXml(clip(p, chars))}</text>
</g>`,
    )
    .join("\n");
  return more > 0 ? `${rows}\n<text x="72" y="${top + shown.length * rowH + 22}" font-size="21" font-weight="600" fill="#a8a3d1">+ ${more} more</text>` : rows;
}

const kindOf = (c: CardInput) => (c.picks.length > 1 ? `${c.picks.length}-PICK COMBO` : "SINGLE");
const oddsOf = (c: CardInput) => (c.odds ? `${c.odds.toFixed(2)}×` : "–");
const chanceOf = (c: CardInput) => (c.chance !== null ? `${(c.chance * 100).toFixed(c.chance < 0.1 ? 1 : 0)}% chance` : "");

/** 1200×630 link preview for X, Telegram and Discord. */
export function comboCardWide(c: CardInput): string {
  const W2 = 1200;
  const H2 = 630;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W2}" height="${H2}" viewBox="0 0 ${W2} ${H2}" font-family="${FONT}">
${DEFS}
<rect width="${W2}" height="${H2}" fill="url(#bg)"/>
<rect width="${W2}" height="${H2}" fill="url(#halo)"/>
<g transform="translate(64 60)">
  ${LOGO}
  <text x="1072" y="25" text-anchor="end" font-size="18" font-weight="700" letter-spacing="2" fill="#a8a3d1">${escapeXml(c.category.toUpperCase())}</text>
</g>
<text x="64" y="166" font-size="50" font-weight="800" fill="#ffffff">${escapeXml(clip(c.game, 34))}</text>
<text x="64" y="206" font-size="19" font-weight="700" letter-spacing="2.5" fill="#a586ff">${kindOf(c)}</text>
${pickRows(c.picks, 238, 660, 4, 40)}
<g transform="translate(788 238)">
  <rect width="348" height="320" rx="22" fill="#211d4d" stroke="#3a3480" stroke-width="2"/>
  <text x="32" y="58" font-size="19" font-weight="700" letter-spacing="2" fill="#a8a3d1">ODDS</text>
  <text x="32" y="148" font-size="84" font-weight="800" fill="url(#glow)">${oddsOf(c)}</text>
  <text x="32" y="198" font-size="24" font-weight="700" fill="#f4f2ff">${escapeXml(chanceOf(c))}</text>
  <line x1="32" y1="232" x2="316" y2="232" stroke="#3a3480" stroke-width="2" stroke-dasharray="2 8" stroke-linecap="round"/>
  <text x="32" y="270" font-size="18" font-weight="600" fill="#a8a3d1">${escapeXml(c.when)}</text>
  <text x="32" y="298" font-size="18" font-weight="600" fill="#a8a3d1">Solana devnet · test USDC</text>
</g>
</svg>`;
}

export function comboCard(c: CardInput): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}" font-family="${FONT}">
${DEFS}
<rect width="${W}" height="${W}" fill="url(#bg)"/>
<rect width="${W}" height="${W}" fill="url(#halo)"/>
<g transform="translate(64 72)">
  ${LOGO}
  <text x="672" y="25" text-anchor="end" font-size="18" font-weight="700" letter-spacing="2" fill="#a8a3d1">${escapeXml(c.category.toUpperCase())}</text>
</g>
<text x="64" y="168" font-size="40" font-weight="800" fill="#ffffff">${escapeXml(clip(c.game, 30))}</text>
<text x="64" y="208" font-size="19" font-weight="700" letter-spacing="2.5" fill="#a586ff">${kindOf(c)}</text>
${pickRows(c.picks, 250, 672, 5, 40)}
<line x1="64" y1="652" x2="736" y2="652" stroke="#2c2763" stroke-width="2" stroke-dasharray="2 8" stroke-linecap="round"/>
<text x="64" y="700" font-size="19" font-weight="700" letter-spacing="2" fill="#a8a3d1">ODDS</text>
<text x="64" y="748" font-size="50" font-weight="800" fill="url(#glow)">${oddsOf(c)}</text>
<text x="736" y="700" text-anchor="end" font-size="21" font-weight="600" fill="#f4f2ff">${escapeXml(chanceOf(c))}</text>
<text x="736" y="736" text-anchor="end" font-size="18" fill="#a8a3d1">${escapeXml(c.when)} · Solana devnet</text>
</svg>`;
}
