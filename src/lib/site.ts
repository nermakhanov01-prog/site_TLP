export const site = {
  name: "Turan Law Partners",
  phone: "+77066160500",
  phoneDisplay: "+7 706 616 05 00",
  phoneHref: "tel:+77066160500",
  whatsapp: "https://wa.me/77066160500",
  email: "info@turanlaw.kz",
  address: {
    ru: "г. Астана, Коргалжынское шоссе 19Т, БЦ «Коргалжын», кабинет 209, сектор Б",
    kk: "Астана қ., Қорғалжын тас жолы 19Т, «Қорғалжын» БО, 209-кабинет, Б секторы",
  },
  city: {
    ru: "Астана",
    kk: "Астана",
  },
  domain: "https://turanlaw.kz",
  social: {
    instagram: "https://instagram.com/turanlaw",
  },
} as const;

export type Locale = "ru" | "kk";
export const locales: Locale[] = ["ru", "kk"];
export const defaultLocale: Locale = "ru";
