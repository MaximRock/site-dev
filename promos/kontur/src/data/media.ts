import type { ImageMetadata } from "astro";
import agencyExterior from "../assets/images/photos/agency-exterior.webp";
import agencyLobby from "../assets/images/photos/agency-lobby.webp";
import agencyMeeting from "../assets/images/photos/agency-meeting.webp";
import architectureLight from "../assets/images/photos/architecture-light.webp";
import auroraDusk from "../assets/images/photos/aurora-dusk.webp";
import auroraFacade from "../assets/images/photos/aurora-facade.webp";
import countryDusk from "../assets/images/photos/country-dusk.webp";
import countryVilla from "../assets/images/photos/country-villa.webp";
import courtyardGreen from "../assets/images/photos/courtyard-green.webp";
import courtyard from "../assets/images/photos/courtyard.webp";
import districtDusk from "../assets/images/photos/district-dusk.webp";
import interiorBedroom from "../assets/images/photos/interior-bedroom.webp";
import interiorLiving from "../assets/images/photos/interior-living.webp";
import officeLobby from "../assets/images/photos/office-lobby.webp";
import portOffice from "../assets/images/photos/port-office.webp";
import studioOffice from "../assets/images/photos/studio-office.webp";
import teamAnna from "../assets/images/photos/team-anna.webp";
import teamDmitry from "../assets/images/photos/team-dmitry.webp";
import teamElena from "../assets/images/photos/team-elena.webp";
import teamGroup from "../assets/images/photos/team-group.webp";
import teamMaxim from "../assets/images/photos/team-maxim.webp";
import teamOlga from "../assets/images/photos/team-olga.webp";

export interface SitePhoto {
  src: ImageMetadata;
  alt: string;
}

export const PHOTOS = {
  "aurora-dusk": {
    src: auroraDusk,
    alt: "Две стеклянные башни жилого комплекса на закате",
  },
  "aurora-facade": {
    src: auroraFacade,
    alt: "Фасад жилого комплекса с панорамными лоджиями над городом",
  },
  "courtyard-green": {
    src: courtyardGreen,
    alt: "Зелёный двор нового жилого комплекса",
  },
  courtyard: {
    src: courtyard,
    alt: "Двор жилого комплекса с мощением и местами отдыха",
  },
  "country-dusk": {
    src: countryDusk,
    alt: "Загородный дом с панорамным остеклением в сосновом лесу на закате",
  },
  "country-villa": {
    src: countryVilla,
    alt: "Современная вилла с террасой и садом в лесу",
  },
  "port-office": {
    src: portOffice,
    alt: "Стеклянный фасад офисного центра со входом",
  },
  "office-lobby": {
    src: officeLobby,
    alt: "Офисное лобби с каменным ресепшеном, стеклом и зеленью",
  },
  "agency-exterior": {
    src: agencyExterior,
    alt: "Фасад офиса Контура с высокими окнами и зеленью у входа",
  },
  "agency-lobby": {
    src: agencyLobby,
    alt: "Лобби офиса Контура с каменным ресепшеном и растениями",
  },
  "agency-meeting": {
    src: agencyMeeting,
    alt: "Переговорная комната офиса Контура с большим столом и панорамными окнами",
  },
  "district-dusk": {
    src: districtDusk,
    alt: "Жилой квартал с зелёными дворами на закате",
  },
  "architecture-light": {
    src: architectureLight,
    alt: "Бетонная стена с тенями деревьев, стеклом и подсветкой",
  },
  "interior-living": {
    src: interiorLiving,
    alt: "Гостиная с панорамными окнами и видом на город",
  },
  "interior-bedroom": {
    src: interiorBedroom,
    alt: "Спальня с панорамным окном и видом на город",
  },
  "studio-office": {
    src: studioOffice,
    alt: "Офис студии Style | Logic с рабочими местами и панорамными окнами",
  },
  "team-anna": {
    src: teamAnna,
    alt: "Анна, руководитель отдела продаж",
  },
  "team-maxim": {
    src: teamMaxim,
    alt: "Максим, старший менеджер по новостройкам",
  },
  "team-elena": {
    src: teamElena,
    alt: "Елена, менеджер по работе с клиентами",
  },
  "team-dmitry": {
    src: teamDmitry,
    alt: "Дмитрий, эксперт по коммерческой недвижимости",
  },
  "team-olga": {
    src: teamOlga,
    alt: "Ольга, юрист по сделкам",
  },
  "team-group": {
    src: teamGroup,
    alt: "Команда Контура в офисе: Анна, Максим, Елена, Дмитрий и Ольга",
  },
} satisfies Record<string, SitePhoto>;

export type PhotoKey = keyof typeof PHOTOS;
