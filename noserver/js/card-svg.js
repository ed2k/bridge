/* Pure code-generated playing card SVGs (~4.5 KB vs 7.8 MB static SVGs).
 * Zero external image fetches, zero DOM id collisions, and native CSS currentColor
 * support (works automatically with 2-color and 4-color bridge decks).
 */

import { CLUBS, DIAMONDS, HEARTS, SPADES, RANK_CHARS, cardSuit } from "./bridge-core.js";

// Crisp playing-card suit paths centered at (0, 0), nominal height ~22 units
const SUIT_PATHS = {
  [SPADES]: "M0-11 C-3-5 -10-1 -10 3.5 C-10 7 -7 9 -4 8 C-2.4 7.5 -1.4 6.4 -0.9 5.3 C-1.2 8 -2.3 9.7 -4.4 11 L4.4 11 C2.3 9.7 1.2 8 0.9 5.3 C1.4 6.4 2.4 7.5 4 8 C7 9 10 7 10 3.5 C10-1 3-5 0-11 Z",
  [HEARTS]: "M0 10.5 C-2.8 6 -10.5 1.5 -10.5-3.6 C-10.5-7.6 -7.4-10.2 -4.2-10.2 C-1.8-10.2 -0.4-8.8 0-7.2 C0.4-8.8 1.8-10.2 4.2-10.2 C7.4-10.2 10.5-7.6 10.5-3.6 C10.5 1.5 2.8 6 0 10.5 Z",
  [DIAMONDS]: "M0-11.2 C2.8-5.6 5.6-2.8 9.6 0 C5.6 2.8 2.8 5.6 0 11.2 C-2.8 5.6 -5.6 2.8 -9.6 0 C-5.6-2.8 -2.8-5.6 0-11.2 Z",
  [CLUBS]: "M0-10.6 C-2.8-10.6 -4.9-8.5 -4.9-5.9 C-4.9-4.5 -4.3-3.2 -3.3-2.4 C-4.1-2.8 -5-3 -6-3 C-8.6-3 -10.6-0.9 -10.6 1.7 C-10.6 4.3 -8.6 6.4 -6 6.4 C-3.7 6.4 -1.9 4.8 -1.4 2.8 C-1.4 6.4 -2.5 9 -4.5 10.8 L4.5 10.8 C2.5 9 1.4 6.4 1.4 2.8 C1.9 4.8 3.7 6.4 6 6.4 C8.6 6.4 10.6 4.3 10.6 1.7 C10.6-0.9 8.6-3 6-3 C5-3 4.1-2.8 3.3-2.4 C4.3-3.2 4.9-4.5 4.9-5.9 C4.9-8.5 2.8-10.6 0-10.6 Z",
};

// Standard pip coordinates inside viewBox 0 0 140 196 (balanced clear of top-left jumbo corner)
// Each entry: [x, y, flip]
const L = 52;
const C = 76;
const R = 100;
const PIP_LAYOUTS = {
  2: [[C, 42, 0], [C, 154, 1]],
  3: [[C, 40, 0], [C, 98, 0], [C, 156, 1]],
  4: [[L, 42, 0], [R, 42, 0], [L, 154, 1], [R, 154, 1]],
  5: [[L, 42, 0], [R, 42, 0], [C, 98, 0], [L, 154, 1], [R, 154, 1]],
  6: [[L, 42, 0], [R, 42, 0], [L, 98, 0], [R, 98, 0], [L, 154, 1], [R, 154, 1]],
  7: [[L, 42, 0], [R, 42, 0], [C, 70, 0], [L, 98, 0], [R, 98, 0], [L, 154, 1], [R, 154, 1]],
  8: [[L, 42, 0], [R, 42, 0], [C, 70, 0], [L, 98, 0], [R, 98, 0], [C, 126, 1], [L, 154, 1], [R, 154, 1]],
  9: [[L, 38, 0], [R, 38, 0], [L, 78, 0], [R, 78, 0], [C, 98, 0], [L, 118, 1], [R, 118, 1], [L, 158, 1], [R, 158, 1]],
  10: [[L, 38, 0], [R, 38, 0], [C, 58, 0], [L, 78, 0], [R, 78, 0], [L, 118, 1], [R, 118, 1], [C, 138, 1], [L, 158, 1], [R, 158, 1]],
};

function pip(suit, x, y, scale = 1.05, flip = 0) {
  const rot = flip ? " rotate(180)" : "";
  return `<path d="${SUIT_PATHS[suit]}" transform="translate(${x} ${y}) scale(${scale})${rot}" fill="currentColor"/>`;
}

function renderCourtCenter(rankChar, suit) {
  const accent = (suit === HEARTS || suit === DIAMONDS) ? "#b91c1c" : "#1e3a8a";
  const gold = "#d4a017";
  const bgTint = (suit === HEARTS || suit === DIAMONDS) ? "#fff7f5" : "#f4f7fc";

  // Stylized double-headed royal emblem per court rank
  let emblem;
  if (rankChar === "K") {
    // 5-point royal crown + cross finial
    emblem = `
      <path d="M-24 12 L-28-10 L-12 0 L0-18 L12 0 L28-10 L24 12 Z" fill="${gold}" stroke="#7c5607" stroke-width="1.6" stroke-linejoin="round"/>
      <rect x="-24" y="12" width="48" height="7" rx="2" fill="${accent}" stroke="#7c5607" stroke-width="1.2"/>
      <circle cx="-28" cy="-12" r="2.6" fill="${gold}"/>
      <circle cx="0" cy="-21" r="3" fill="${gold}"/>
      <circle cx="28" cy="-12" r="2.6" fill="${gold}"/>
      <circle cx="-12" cy="15.5" r="1.8" fill="#fef08a"/>
      <circle cx="0" cy="15.5" r="2" fill="#fef08a"/>
      <circle cx="12" cy="15.5" r="1.8" fill="#fef08a"/>
    `;
  } else if (rankChar === "Q") {
    // Graceful coronet tiara with jeweled arches
    emblem = `
      <path d="M-22 12 C-24-4 -14-12 -10-2 C-6-16 6-16 10-2 C14-12 24-4 22 12 Z" fill="${gold}" stroke="#7c5607" stroke-width="1.5" stroke-linejoin="round"/>
      <rect x="-22" y="12" width="44" height="6" rx="2.5" fill="${accent}" stroke="#7c5607" stroke-width="1.2"/>
      <circle cx="0" cy="-17" r="3.2" fill="${accent}" stroke="${gold}" stroke-width="1.5"/>
      <circle cx="-18" cy="-9" r="2.4" fill="#fef08a" stroke="#7c5607" stroke-width="1"/>
      <circle cx="18" cy="-9" r="2.4" fill="#fef08a" stroke="#7c5607" stroke-width="1"/>
    `;
  } else {
    // Jack: heraldic shield + feathered crest
    emblem = `
      <path d="M-19-14 L19-14 L19 2 C19 14 0 22 0 22 C0 22 -19 14 -19 2 Z" fill="${accent}" stroke="${gold}" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M0-14 L0 21 M-18-3 L18-3" stroke="${gold}" stroke-width="1.6" opacity="0.85"/>
      <path d="M-10-14 C-14-24 -2-26 2-19 C6-26 16-23 11-14" fill="none" stroke="${gold}" stroke-width="2.4" stroke-linecap="round"/>
    `;
  }

  return `
    <rect x="34" y="20" width="84" height="156" rx="6" fill="${bgTint}" stroke="${gold}" stroke-width="1.8"/>
    <rect x="38" y="24" width="76" height="148" rx="4" fill="none" stroke="${accent}" stroke-width="0.9" opacity="0.45"/>
    <line x1="38" y1="98" x2="114" y2="98" stroke="${gold}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>
    <g transform="translate(76 62)">${emblem}</g>
    <g transform="translate(76 134) rotate(180)">${emblem}</g>
    <circle cx="76" cy="98" r="16" fill="#ffffff" stroke="${gold}" stroke-width="1.6"/>
    ${pip(suit, 76, 98, 1.05, 0)}
    ${pip(suit, 49, 37, 0.58, 0)}
    ${pip(suit, 103, 159, 0.58, 1)}
  `;
}

function renderAceCenter(suit) {
  const filigree = suit === SPADES
    ? `<circle cx="76" cy="98" r="34" fill="none" stroke="#d4a017" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.75"/>
       <circle cx="76" cy="98" r="28" fill="none" stroke="currentColor" stroke-width="0.9" opacity="0.28"/>`
    : "";
  return `${filigree}${pip(suit, 76, 98, 2.55, 0)}`;
}

const cardCache = new Array(52);

export function renderCardSvg(cardId) {
  if (cardCache[cardId]) return cardCache[cardId];

  const suit = cardSuit(cardId);
  const rankIdx = cardId % 13; // 0='2' .. 12='A'
  const rankChar = RANK_CHARS[rankIdx];
  const rankLabel = rankChar === "T" ? "10" : rankChar;
  const numVal = rankIdx + 2;

  let body;
  if (numVal === 14) {
    body = renderAceCenter(suit);
  } else if (numVal >= 11) {
    body = renderCourtCenter(rankChar, suit);
  } else {
    const scale = numVal >= 9 ? 0.96 : 1.08;
    body = PIP_LAYOUTS[numVal].map(([x, y, flip]) => pip(suit, x, y, scale, flip)).join("");
  }

  // Bottom-right inverted corner index (top-left is rendered by .bc-jumbo-corner)
  const brCorner = `
    <g transform="translate(124 180) rotate(180)" fill="currentColor">
      <text x="0" y="6" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="${rankLabel === "10" ? 16 : 18}" font-weight="800" letter-spacing="-0.8">${rankLabel}</text>
      <path d="${SUIT_PATHS[suit]}" transform="translate(0 18) scale(0.62)" fill="currentColor"/>
    </g>
  `;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 196" aria-hidden="true" focusable="false">
    <rect x="0" y="0" width="140" height="196" rx="8" fill="#ffffff"/>
    ${body}
    ${brCorner}
  </svg>`;

  cardCache[cardId] = svg;
  return svg;
}

let backCache = null;

export function renderCardBackSvg() {
  if (backCache) return backCache;
  // Pure geometry cross-hatch lattice + center medallion (no <defs> IDs to collide across cards)
  const lines = [];
  for (let d = -120; d <= 160; d += 14) {
    const x1a = Math.max(12, d);
    const y1a = 12 + Math.max(0, 12 - d);
    const x2a = Math.min(128, d + 172);
    const y2a = 184 - Math.max(0, d + 172 - 128);
    if (x1a < x2a && y1a < y2a) lines.push(`M${x1a} ${y1a}L${x2a} ${y2a}`);

    const x1b = Math.max(12, d);
    const y1b = 184 - Math.max(0, 12 - d);
    const x2b = Math.min(128, d + 172);
    const y2b = 12 + Math.max(0, d + 172 - 128);
    if (x1b < x2b && y1b > y2b) lines.push(`M${x1b} ${y1b}L${x2b} ${y2b}`);
  }

  backCache = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 196" aria-hidden="true" focusable="false">
    <rect x="0" y="0" width="140" height="196" rx="8" fill="#ffffff"/>
    <rect x="8" y="8" width="124" height="180" rx="5" fill="#1e3a8a"/>
    <rect x="12" y="12" width="116" height="172" rx="3" fill="none" stroke="#93c5fd" stroke-width="1.4"/>
    <path d="${lines.join(" ")}" stroke="#60a5fa" stroke-width="1" opacity="0.38"/>
    <polygon points="70,56 100,98 70,140 40,98" fill="#172554" stroke="#facc15" stroke-width="2"/>
    <polygon points="70,70 89,98 70,126 51,98" fill="none" stroke="#93c5fd" stroke-width="1.3"/>
    <circle cx="70" cy="98" r="8" fill="#facc15"/>
  </svg>`;
  return backCache;
}
