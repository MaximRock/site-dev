import type { APIRoute } from "astro";
import { SITE_URL, SITEMAP_PAGES } from "../data/seo.js";

export const prerender = true;

export const GET: APIRoute = ({ site }) => {
  const base = site ?? new URL(SITE_URL);
  const urls = SITEMAP_PAGES.map(
    ({ path, changefreq, priority }) => `  <url>
    <loc>${new URL(path, base).href}</loc>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`,
  ).join("\n");

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;

  return new Response(body, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
    },
  });
};
