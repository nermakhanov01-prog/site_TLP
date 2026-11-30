import { site } from "@/lib/site";
import { defineTool } from "../registry";

export const contactsTool = defineTool({
  name: "get_company_info",
  description:
    "Возвращает официальные контакты, телефон, WhatsApp, email, адрес офиса Turan Law Partners в Астане и ссылки на анкету.",
  promptHint: {
    ru: "когда клиент уточняет адрес офиса, телефон, WhatsApp или способы связи.",
    kk: "клиент кеңсе мекенжайын, телефонды немесе байланыс жолдарын сұрағанда шақыр.",
  },
  parameters: {
    type: "object",
    properties: {},
  },
  execute(_args, context) {
    const ru = context.locale !== "kk";
    return {
      data: {
        company: site.name,
        phone: site.phoneDisplay,
        whatsapp: site.whatsapp,
        email: site.email,
        address: ru ? site.address.ru : site.address.kk,
        city: ru ? site.city.ru : site.city.kk,
        quizUrl: `/${context.locale}/quiz`,
        contactsUrl: `/${context.locale}/contacts`,
      },
      actions: [
        {
          id: "contact-wa",
          label: "WhatsApp",
          href: site.whatsapp,
          external: true,
          variant: "primary",
        },
        {
          id: "contact-quiz",
          label: ru ? "Пройти анкету" : "Сауалнамадан өту",
          href: `/${context.locale}/quiz`,
          variant: "outline",
        },
      ],
    };
  },
});
