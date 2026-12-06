/**
 * Regenerates the raster brand images from inline SVG sources:
 *
 *   node scripts/generate-brand-images.mjs
 *
 * Writes (into src/app/, picked up by Next.js file conventions):
 * - apple-icon.png     180x180  PWA / iOS home screen
 * - opengraph-image.png 1200x630 social previews
 * - twitter-image.png  1200x630 same artwork for the twitter card
 *
 * Colours match src/styles/tokens.css (light theme): ink #111110,
 * sand #d8be98, page #F6F5F1. Re-run this after changing the mark in
 * src/components/layout/Brand.tsx.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');

const INK = '#111110';
const SAND = '#d8be98';
const PAGE = '#F6F5F1';

const brandMark = (size, inset, bg, fg, rx) => `
  <rect width="${size}" height="${size}" rx="${rx}" fill="${bg}"/>
  <g transform="translate(${inset} ${inset}) scale(${(size - inset * 2) / 28})" stroke="${fg}" stroke-width="2.1" stroke-linecap="round">
    <path d="M8 6.5v15M9 14.5 18.5 6M9.5 14l9.5 8"/>
    <path d="m15.5 10.5 4-4M15.5 18l4 4" stroke-opacity="0.65"/>
  </g>`;

const appleIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
  ${brandMark(180, 34, INK, SAND, 0)}
</svg>`;

const socialCard = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${PAGE}"/>
  <g transform="translate(72 60)">${brandMark(56, 10, INK, SAND, 12)}</g>
  <text x="72" y="300" font-family="Georgia, 'Times New Roman', serif" font-size="116" letter-spacing="-3" fill="${INK}">Kavora</text>
  <text x="76" y="378" font-family="Helvetica, Arial, sans-serif" font-size="36" fill="#4b4a45">Focused chat, live web search, and deep research.</text>
  <rect x="72" y="436" width="128" height="6" rx="3" fill="${SAND}"/>
  <text x="72" y="566" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#8a877f">kavora-lyart.vercel.app</text>
</svg>`;

const jobs = [
  ['apple-icon.png', appleIcon, 180],
  ['opengraph-image.png', socialCard, null],
  ['twitter-image.png', socialCard, null],
];

await mkdir(appDir, { recursive: true });
for (const [name, svg, size] of jobs) {
  const pipeline = sharp(Buffer.from(svg));
  const out = size
    ? pipeline.resize(size, size).png()
    : pipeline.png();
  await out.toFile(path.join(appDir, name));
  console.log(`wrote src/app/${name}`);
}
