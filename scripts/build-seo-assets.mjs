import { mkdir } from "node:fs/promises";
import sharp from "sharp";

const deep = "#f4efe5";
const surface = "#f6f5ef";
const card = "#fffcf6";
const heading = "#1a1611";
const body = "#423a30";
const muted = "#6b6154";
const line = "#ddd2c1";
const accent = "#c63a22";

await mkdir("public/og", { recursive: true });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${deep}"/>
  <rect x="780" width="420" height="630" fill="${surface}"/>
  <rect x="779" width="1" height="630" fill="${line}"/>
  <rect x="72" y="64" width="48" height="4" fill="${accent}"/>
  <text x="72" y="112" fill="${muted}" font-family="DejaVu Sans" font-size="18" font-weight="700" letter-spacing="3">ВЕБ-СТУДИЯ / СТИЛЬ И ЛОГИКА</text>
  <text x="72" y="214" fill="${heading}" font-family="DejaVu Sans" font-size="64" font-weight="700" letter-spacing="-2">Создание сайтов</text>
  <text x="72" y="286" fill="${heading}" font-family="DejaVu Sans" font-size="64" font-weight="700" letter-spacing="-2">для бизнеса</text>
  <text x="72" y="372" fill="${body}" font-family="DejaVu Sans" font-size="24">Дизайн, разработка и запуск под ключ</text>
  <rect x="72" y="430" width="612" height="1" fill="${line}"/>
  <text x="72" y="474" fill="${body}" font-family="DejaVu Sans" font-size="20">Лендинги · Сайты-визитки · Многостраничники</text>
  <text x="72" y="568" fill="${muted}" font-family="DejaVu Sans" font-size="18" letter-spacing="1">style-logic.ru</text>
  <rect x="840" y="215" width="300" height="200" fill="${card}" stroke="${line}" stroke-width="1"/>
</svg>`;

const base = await sharp(Buffer.from(svg)).png().toBuffer();
const logo = await sharp("public/logo.png").resize(300, 200, { fit: "contain" }).toBuffer();

await sharp(base)
  .composite([{ input: logo, left: 840, top: 215 }])
  .png({ compressionLevel: 9, palette: true, quality: 92 })
  .toFile("public/og/og-default.png");

await sharp("public/favicon.svg")
  .resize(512, 512)
  .png({ compressionLevel: 9, palette: true, quality: 92 })
  .toFile("public/logo-512.png");

console.log("build-seo-assets: public/og/og-default.png 1200x630");
console.log("build-seo-assets: public/logo-512.png 512x512");
