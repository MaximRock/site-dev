import { PROPERTIES, type Property } from "../data/properties";
import { CONTACTS, SITE } from "../data/site";
import { AGENCY } from "../data/team";
import { withBase } from "./withBase";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

const postalAddress = (streetAddress: string, addressLocality: string) => ({
  "@type": "PostalAddress",
  streetAddress,
  addressLocality,
  addressCountry: "RU",
});

export function buildSiteSchema(site: URL, ogImage: string) {
  const siteRoot = new URL(withBase("/"), site).href;
  const organizationId = new URL(withBase("/#organization"), site).href;
  const websiteId = new URL(withBase("/#website"), site).href;
  const areaServed = [...new Set(PROPERTIES.map((property) => property.city))].map((name) => ({
    "@type": "Place",
    name,
  }));

  const organization = {
    "@context": "https://schema.org",
    "@type": "RealEstateAgent",
    "@id": organizationId,
    name: SITE.name,
    slogan: SITE.tagline,
    url: siteRoot,
    logo: new URL(withBase("/icon-512.png"), site).href,
    image: ogImage,
    description: SITE.description,
    telephone: CONTACTS.phone,
    email: CONTACTS.email,
    address: postalAddress(AGENCY.addressLine, AGENCY.city),
    areaServed,
    openingHoursSpecification: [
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: WEEKDAYS,
        opens: "09:00",
        closes: "20:00",
      },
    ],
    sameAs: [CONTACTS.telegram],
  };

  const website = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": websiteId,
    url: siteRoot,
    name: SITE.name,
    description: SITE.description,
    inLanguage: "ru-RU",
    publisher: { "@id": organizationId },
  };

  return [organization, website];
}

export function buildPropertySchema(
  property: Property,
  site: URL,
  canonical: string,
  image: string,
) {
  const type =
    property.type === "commercial"
      ? "OfficeBuilding"
      : property.type === "country"
        ? "House"
        : "Apartment";
  const websiteId = new URL(withBase("/#website"), site).href;
  const organizationId = new URL(withBase("/#organization"), site).href;

  return {
    "@context": "https://schema.org",
    "@type": "RealEstateListing",
    "@id": `${canonical}#listing`,
    name: property.title,
    description: property.summary,
    url: canonical,
    image,
    isPartOf: { "@id": websiteId },
    publisher: { "@id": organizationId },
    about: {
      "@type": type,
      name: property.title,
      description: property.summary,
      url: canonical,
      image,
      address: postalAddress(property.address, property.city),
      ...(property.type === "commercial"
        ? {}
        : {
            floorSize: {
              "@type": "QuantitativeValue",
              minValue: property.areaFrom,
              maxValue: property.areaTo,
              unitCode: "MTK",
            },
          }),
    },
    offers: {
      "@type": "Offer",
      price: property.priceFrom,
      priceCurrency: "RUB",
      availability: "https://schema.org/InStock",
      url: canonical,
    },
  };
}
