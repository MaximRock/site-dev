import { PROPERTIES, type PropertyType } from "./properties";
import { pluralizeRu } from "../lib/format";

const countByType = (type: PropertyType) =>
  PROPERTIES.filter((property) => property.type === type).length;

const countLabel = (count: number) =>
  `${count} ${pluralizeRu(count, "объект", "объекта", "объектов")}`;

export const SITE = {
  name: "Контур",
  tagline: "Пространство для вашей жизни",
  description:
    "Подбор новостроек, коммерческих помещений и загородных домов. Каталог объектов, характеристики и запись на показ.",
  url: "https://style-logic.ru/promo/kontur/",
};

export const CONTACTS = {
  phone: "+7 495 000-00-00",
  phoneUrl: "tel:+74950000000",
  email: "hello@kontur.example",
  emailUrl: "mailto:hello@kontur.example",
  telegram: "https://t.me/kontur_estate",
  telegramLabel: "@kontur_estate",
};

export const DEMO_NOTE = "Демо-проект студии Style | Logic";

export const NAV = [
  { label: "Каталог", href: "/catalog/" },
  { label: "О проекте", href: "/about/" },
  { label: "Команда", href: "/team/" },
  { label: "Услуги", href: "/services/" },
  { label: "Контакты", href: "/contacts/" },
];

export const LEGAL_LINKS = [
  { label: "Политика обработки данных", href: "/privacy/" },
  { label: "Политика cookie", href: "/cookies/" },
];

export const SEGMENTS = [
  {
    id: "newbuild",
    index: "01",
    title: "Новостройки",
    text: "Квартиры от застройщика: старт продаж, готовые дома и инвестиционные лоты.",
    count: countLabel(countByType("newbuild")),
    facts: ["Квартиры от застройщика", "Сроки 2026-2027", "Ипотека и рассрочка"],
    href: "/catalog/",
  },
  {
    id: "commercial",
    index: "02",
    title: "Коммерческая",
    text: "Офисы и помещения под аренду или готовый бизнес в технологичных кварталах.",
    count: countLabel(countByType("commercial")),
    facts: ["Офисы и помещения", "Аренда и продажа", "Паркинг"],
    href: "/catalog/",
  },
  {
    id: "country",
    index: "03",
    title: "Загородная",
    text: "Дома и участки с понятной инфраструктурой и юридической чистотой.",
    count: countLabel(countByType("country")),
    facts: ["Дома и участки", "Охрана и школа", "Выход к лесу"],
    href: "/catalog/",
  },
];

export const ADVANTAGES = [
  {
    num: "01",
    title: "Проверка объекта",
    text: "Документы, обременения и история прав до сделки.",
  },
  {
    num: "02",
    title: "Прозрачные характеристики",
    text: "Площадь, сроки и цена без скрытых условий.",
  },
  {
    num: "03",
    title: "Сопровождение сделки",
    text: "От показа до регистрации в одном окне.",
  },
  {
    num: "04",
    title: "Три сегмента",
    text: "Жильё, коммерция и загородная недвижимость.",
  },
];

export const SERVICES = [
  {
    title: "Подбор объекта",
    text: "Формируем короткий список под бюджет, срок и задачу.",
  },
  {
    title: "Проверка и сделка",
    text: "Проверяем документы и сопровождаем расчёты.",
  },
  {
    title: "Юридическое сопровождение",
    text: "Договор, регистрация и передача объекта.",
  },
];

export const FAQ = [
  {
    q: "Как проходит подбор объекта?",
    a: "Уточняем задачу, бюджет и срок, затем готовим короткий список с полными характеристиками.",
  },
  {
    q: "Проверяете ли вы документы?",
    a: "Да. Проверяем историю прав, обременения и соответствие заявленным характеристикам.",
  },
  {
    q: "Работаете ли с коммерческой недвижимостью?",
    a: "Да, в каталоге есть офисы и помещения под аренду или готовый бизнес.",
  },
];
