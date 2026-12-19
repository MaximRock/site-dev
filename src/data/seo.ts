import { CONTACTS } from "./site.js";
import { CASE_PAGES, SERVICE_PAGES } from "./catalog.js";

export const SITE_NAME = "СТИЛЬ и Логика";
export const SITE_SHORT_NAME = "S|L";
export const SITE_URL = "https://style-logic.ru/";
export const DEFAULT_OG_IMAGE = "/og/og-default.png";
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_ALT = "СТИЛЬ и Логика: создание сайтов для бизнеса";

export const HOME_META = {
  title: "Создание сайтов для бизнеса под ключ | СТИЛЬ и Логика",
  description:
    "Разрабатываем сайты для малого и среднего бизнеса: лендинги, сайты-визитки и многостраничники. Дизайн, Tilda и индивидуальный код. Фиксированная стоимость.",
  ogTitle: "Создание сайтов для бизнеса | СТИЛЬ и Логика",
  ogDescription:
    "Создаём сайты, которые помогают бизнесу получать заявки. Дизайн, разработка и запуск под ключ.",
};

export const PRIVACY_META = {
  title: "Политика обработки персональных данных | СТИЛЬ и Логика",
  description:
    "Порядок обработки и защиты персональных данных пользователей сайта style-logic.ru и Telegram-бота студии в соответствии с Федеральным законом № 152-ФЗ.",
};

export const COOKIES_META = {
  title: "Политика использования cookie-файлов | СТИЛЬ и Логика",
  description:
    "Какие cookie-файлы использует сайт style-logic.ru, зачем нужна Яндекс Метрика и как управлять согласием.",
};

export const REQUISITES_META = {
  title: "Реквизиты и информация об исполнителе | СТИЛЬ и Логика",
  description:
    "Реквизиты и сведения об исполнителе сайта style-logic.ru: Герасименко Ирина Викторовна, самозанятая, ИНН 614500193470, контакты и адрес.",
};

export const SITEMAP_PAGES = [
  { path: "/", changefreq: "monthly", priority: "1.0" },
  { path: "/uslugi/", changefreq: "monthly", priority: "0.9" },
  ...SERVICE_PAGES.map((service) => ({
    path: `/uslugi/${service.slug}/`,
    changefreq: "monthly",
    priority: "0.8",
  })),
  { path: "/keysy/", changefreq: "monthly", priority: "0.8" },
  ...CASE_PAGES.map((item) => ({
    path: `/keysy/${item.slug}/`,
    changefreq: "monthly",
    priority: "0.7",
  })),
  { path: "/privacy/", changefreq: "yearly", priority: "0.3" },
  { path: "/cookies/", changefreq: "yearly", priority: "0.3" },
  { path: "/requisites/", changefreq: "yearly", priority: "0.3" },
];

export function buildOrganizationSchema(site: URL) {
  const root = new URL("/", site).href;

  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": new URL("/#organization", site).href,
    name: SITE_NAME,
    alternateName: SITE_SHORT_NAME,
    url: root,
    logo: new URL("/logo-512.png", site).href,
    image: new URL(DEFAULT_OG_IMAGE, site).href,
    description:
      "Веб-студия «СТИЛЬ и Логика»: дизайн и разработка сайтов для малого и среднего бизнеса.",
    telephone: CONTACTS.phone,
    email: CONTACTS.email,
    areaServed: {
      "@type": "Country",
      name: "Россия",
    },
    contactPoint: {
      "@type": "ContactPoint",
      telephone: CONTACTS.phone,
      email: CONTACTS.email,
      contactType: "customer service",
      availableLanguage: ["Russian"],
      areaServed: "RU",
    },
    sameAs: [CONTACTS.telegram, CONTACTS.max],
  };
}

export function buildWebsiteSchema(site: URL) {
  const organizationId = new URL("/#organization", site).href;

  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": new URL("/#website", site).href,
    url: new URL("/", site).href,
    name: SITE_NAME,
    description:
      "Создание сайтов для малого и среднего бизнеса: лендинги, сайты-визитки и многостраничные сайты.",
    inLanguage: "ru-RU",
    publisher: {
      "@id": organizationId,
    },
  };
}

export function buildSiteSchema(site: URL) {
  return [buildOrganizationSchema(site), buildWebsiteSchema(site)];
}

export function buildServiceSchema(site: URL) {
  return {
    "@context": "https://schema.org",
    "@type": "Service",
    "@id": new URL("/#service", site).href,
    name: "Разработка сайтов для бизнеса",
    serviceType: "Создание и разработка сайтов",
    provider: {
      "@id": new URL("/#organization", site).href,
    },
    areaServed: {
      "@type": "Country",
      name: "Россия",
    },
    description:
      "Создание лендингов, сайтов-визиток и многостраничных сайтов для малого и среднего бизнеса. Дизайн, Tilda и индивидуальный код.",
  };
}

export function buildBreadcrumbSchema(
  items: { name: string; path: string }[],
  site: URL,
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: new URL(item.path, site).href,
    })),
  };
}

export function buildServiceDetailSchema(
  service: {
    name: string;
    description: string;
    path: string;
    serviceType: string;
  },
  site: URL,
) {
  return {
    "@context": "https://schema.org",
    "@type": "Service",
    "@id": new URL(`${service.path}#service`, site).href,
    name: service.name,
    serviceType: service.serviceType,
    description: service.description,
    url: new URL(service.path, site).href,
    provider: {
      "@id": new URL("/#organization", site).href,
    },
    areaServed: {
      "@type": "Country",
      name: "Россия",
    },
  };
}

export function buildItemListSchema(
  items: { name: string; path: string }[],
  site: URL,
  name = "Список страниц",
) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      url: new URL(item.path, site).href,
    })),
  };
}

export function buildCaseSchema(
  item: { name: string; description: string; path: string; image?: string },
  site: URL,
) {
  const url = new URL(item.path, site).href;

  return {
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    "@id": `${url}#case`,
    name: item.name,
    description: item.description,
    url,
    creator: {
      "@id": new URL("/#organization", site).href,
    },
    inLanguage: "ru-RU",
    ...(item.image ? { image: new URL(item.image, site).href } : {}),
  };
}

export function buildFaqSchema(items: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
}
