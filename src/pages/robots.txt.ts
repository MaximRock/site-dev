import type { APIRoute } from "astro";
import { SITE_URL } from "../data/seo.js";

export const prerender = true;

export const GET: APIRoute = ({ site }) => {
  const base = site ?? new URL(SITE_URL);
  const sitemap = new URL("/sitemap.xml", base).href;
  const body = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /404.html

Sitemap: ${sitemap}
`;

  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
};
