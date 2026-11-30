import { formatPrice } from "@/lib/products";
import { site } from "@/lib/site";
import { ATTACHMENT_HEADER, extractMessageText } from "../attachments";
import { loadActiveCatalog } from "../tools/catalog.tool";
import type {
  AIAction,
  AILocale,
  AIProvider,
  AIProviderGenerateInput,
  AIProviderGenerateOutput,
} from "../types";

export type FallbackIntent =
  | "bankruptcy"
  | "collectors"
  | "restructure"
  | "price"
  | "address"
  | "contact"
  | "debt"
  | "file"
  | "hello"
  | "general";

export function detectIntent(text: string): FallbackIntent {
  const t = text.toLowerCase();
  if (/банкрот|банкротт|жою|списать|списан/.test(t)) return "bankruptcy";
  if (/коллектор|қоллектор|давление|қоңырау|угрож/.test(t)) return "collectors";
  if (/реструктур|қайта құрыл|платеж|төлем|сниз/.test(t)) return "restructure";
  if (/цена|стоимость|баға|сколько|қанша|тариф|пакет/.test(t)) return "price";
  if (/адрес|мекенжай|офис|где|қайда|астана/.test(t)) return "address";
  if (/whatsapp|ватсап|телефон|байланыс|связ|позвон/.test(t)) return "contact";
  if (/долг|қарыз|кредит|несие|мфо|мқұ|просроч/.test(t)) return "debt";
  if (/файл|изображен|фото|документ|сурет|құжат|картин/.test(t)) return "file";
  // `\b` only knows ASCII word characters, so it never matches after Cyrillic letters.
  if (
    /^(привет|сәлем|здравствуйте|добрый день|добрый вечер|қайырлы)(?=$|[^a-zа-яёәғқңөұүһі])/u.test(
      t
    )
  )
    return "hello";
  return "general";
}

export function fallbackReply(message: string, locale: AILocale): string {
  const intent = detectIntent(message);
  const ru = locale !== "kk";

  switch (intent) {
    case "hello":
      return ru
        ? "Здравствуйте! Я AI-консультант Turan Law Partners. Помогу разобраться с долгами, кредитами и вариантами решения. Расскажите коротко о вашей ситуации."
        : "Сәлеметсіз бе! Мен Turan Law Partners AI-кеңесшісімін. Қарыз, несие және шешім нұсқалары бойынша көмектесемін. Жағдайыңызды қысқаша айтыңыз.";
    case "file":
      return ru
        ? "Файл получен, но сейчас я не могу проанализировать его автоматически. Опишите коротко, что в документе (сумма долга, банк, просрочка) — подскажу следующий шаг. Или отправьте файл юристу в WhatsApp."
        : "Файл қабылданды, бірақ қазір оны автоматты түрде талдай алмаймын. Құжаттағы негізгіні қысқаша жазыңыз (қарыз сомасы, банк, мерзімі өткен төлем) — келесі қадамды айтамын. Немесе WhatsApp арқылы заңгерге жіберіңіз.";
    case "bankruptcy":
      return ru
        ? `Банкротство физлица в Казахстане возможно при соблюдении условий закона — это не универсальное решение для всех. Обычно сначала смотрим сумму долга, доход, имущество и просрочки. Могу предложить пройти анкету на сайте (/ru/quiz) или записаться на консультацию: WhatsApp или ${site.phoneDisplay}.`
        : `Жеке тұлға банкроттығы заң шарттары орындалғанда ғана мүмкін — бәріне бірдей шешім емес. Алдымен қарыз сомасы, табыс, мүлік және мерзімі өткен төлемдерді қараймыз. Сауалнама (/kk/quiz) немесе кеңес: WhatsApp / ${site.phoneDisplay}.`;
    case "collectors":
      return ru
        ? "Если коллекторы давят незаконно — это можно фиксировать и останавливать в правовом поле. Не подписывайте сомнительные бумаги под давлением. Опишите, что именно происходит (звонки, угрозы, визиты) — подскажу следующий шаг или направлю к юристу."
        : "Коллекторлар заңсыз қысым жасаса — мұны құқықтық тұрғыда тіркеп, тоқтатуға болады. Қысыммен күдікті құжатқа қол қоймаңыз. Не болып жатқанын айтыңыз — келесі қадамды ұсынамын.";
    case "restructure":
      return ru
        ? "Реструктуризация часто помогает снизить платежи или изменить график через переговоры с банком/МФО. Для оценки нужны: сумма долга, число кредиторов и есть ли просрочка. Хотите — оставьте телефон, или напишите в WhatsApp."
        : "Қайта құрылымдау көбіне төлемді азайтуға немесе кестені өзгертуге көмектеседі. Қарыз сомасы, кредитор саны және мерзімі өткен төлем бар-жоғы керек. Телефон қалдырыңыз немесе WhatsApp жазыңыз.";
    case "price":
      return ru
        ? "Стоимость зависит от услуги: консультация, переговоры, защита от коллекторов или банкротство. Актуальные пакеты есть в разделе «Пакеты услуг». Могу сориентировать, если опишете задачу — или откройте /ru/shop."
        : "Баға қызметке байланысты: кеңес, келіссөз, коллектордан қорғау немесе банкроттық. Пакеттер «Қызмет пакеттері» бөлімінде. /kk/shop ашыңыз немесе міндетіңізді айтыңыз.";
    case "address":
      return ru
        ? `Офис: ${site.address.ru}. Телефон: ${site.phoneDisplay}. Консультации — по записи.`
        : `Кеңсе: ${site.address.kk}. Телефон: ${site.phoneDisplay}. Кеңес — жазылым бойынша.`;
    case "contact":
      return ru
        ? `Связаться можно по телефону ${site.phoneDisplay} или в WhatsApp: ${site.whatsapp}. Также можно оставить заявку через анкету /ru/quiz.`
        : `Байланыс: ${site.phoneDisplay} немесе WhatsApp: ${site.whatsapp}. Сауалнама: /kk/quiz.`;
    case "debt":
      return ru
        ? "По долгам обычно есть несколько путей: переговоры с банком, реструктуризация, защита от коллекторов или, в ряде случаев, банкротство. Напишите сумму примерно и есть ли просрочка — подскажу, с чего начать."
        : "Қарыз бойынша әдетте бірнеше жол бар: банкпен келіссөз, қайта құрылымдау, коллектордан қорғау немесе кейде банкроттық. Шамамен сома мен мерзімі өткен төлем бар-жоғын жазыңыз.";
    default:
      return ru
        ? `Я AI-консультант Turan Law Partners. Помогаю с вопросами по кредитам, долгам и юридической защите в Казахстане. Расскажите ситуацию подробнее — или позвоните ${site.phoneDisplay}, WhatsApp, либо пройдите анкету /ru/quiz.`
        : `Мен Turan Law Partners AI-кеңесшісімін. Қазақстанда несие, қарыз және заң қорғауы бойынша көмектесемін. Жағдайды толығырақ жазыңыз — немесе ${site.phoneDisplay}, WhatsApp, /kk/quiz.`;
  }
}

function buildFallbackActions(
  intent: FallbackIntent,
  locale: AILocale
): AIAction[] {
  const ru = locale !== "kk";
  const quizAction: AIAction = {
    id: "quiz",
    label: ru ? "Пройти анкету" : "Сауалнамадан өту",
    href: `/${locale}/quiz`,
    variant: "primary",
  };
  const shopAction: AIAction = {
    id: "shop",
    label: ru ? "Пакеты услуг" : "Қызмет пакеттері",
    href: `/${locale}/shop`,
    variant: "outline",
  };
  const whatsappAction: AIAction = {
    id: "whatsapp",
    label: "WhatsApp",
    href: site.whatsapp,
    external: true,
    variant: "outline",
  };

  if (intent === "price") return [shopAction, quizAction];
  if (intent === "bankruptcy" || intent === "restructure" || intent === "debt") {
    return [quizAction, shopAction];
  }
  if (intent === "contact" || intent === "collectors" || intent === "file") {
    return [whatsappAction, quizAction];
  }
  return [];
}

export class RuleFallbackProvider implements AIProvider {
  readonly name = "fallback";

  isAvailable(): boolean {
    return true;
  }

  async generate(
    input: AIProviderGenerateInput
  ): Promise<AIProviderGenerateOutput> {
    const locale = input.context.locale;
    const ru = locale !== "kk";

    // If a primary LLM executed a tool in Step 0 and failed on Step 1 summarization,
    // reflect the actual tool outcome so the client gets an accurate confirmation.
    const recentToolMsgs = [...input.messages]
      .reverse()
      .filter(
        (m): m is Extract<typeof m, { role: "tool" }> => m.role === "tool"
      );

    for (const toolMsg of recentToolMsgs) {
      try {
        const parsed = JSON.parse(toolMsg.content) as {
          ok?: boolean;
          data?: Record<string, unknown>;
        };
        if (!parsed.ok || !parsed.data) continue;

        if (
          toolMsg.name === "create_consultation_lead" &&
          parsed.data.submitted === true
        ) {
          return {
            content: ru
              ? `Спасибо, ${String(parsed.data.name || "")}! Ваша заявка принята. Юрист свяжется с вами по номеру ${String(parsed.data.phone || "")} в ближайшее время.`
              : `Рақмет, ${String(parsed.data.name || "")}! Өтініміңіз қабылданды. Заңгер жақын арада ${String(parsed.data.phone || "")} нөміріне хабарласады.`,
            provider: this.name,
            model: "rule-tool-recovery",
          };
        }

        if (
          toolMsg.name === "create_service_order" &&
          parsed.data.created === true
        ) {
          const total = String(parsed.data.formattedTotal || "");
          return {
            content: ru
              ? `Ваш заказ принят${total ? ` (сумма: ${total})` : ""}. Наш специалист свяжется с вами для подтверждения деталей.`
              : `Тапсырысыңыз қабылданды${total ? ` (сомасы: ${total})` : ""}. Маманымыз нақтылау үшін сізбен хабарласады.`,
            provider: this.name,
            model: "rule-tool-recovery",
          };
        }
      } catch {
        // Ignore malformed tool payload
      }
    }

    const lastUser = [...input.messages]
      .reverse()
      .find((m) => m.role === "user");
    const lastText = lastUser ? extractMessageText(lastUser.content) : "";
    // Detect intent only from what the client typed — file contents (contracts, court
    // orders) contain words like "долг" or "банкротство" and would skew the reply.
    const hasAttachment = lastText.includes(ATTACHMENT_HEADER);
    const ownText = hasAttachment
      ? lastText.split(ATTACHMENT_HEADER)[0].trim()
      : lastText;
    let intent = detectIntent(ownText);
    if (hasAttachment && (intent === "general" || intent === "hello")) {
      intent = "file";
    }

    if (intent === "price") {
      try {
        const products = await loadActiveCatalog();
        if (products.length > 0) {
          const summary = products
            .slice(0, 4)
            .map((p) => `${p.title} — ${formatPrice(p.price, p.currency)}`)
            .join("; ");
          const content = ru
            ? `Актуальные услуги и продукты: ${summary}. Подробное описание каждого пакета доступно в каталоге — или опишите вашу ситуацию, чтобы подобрать оптимальный вариант.`
            : `Ағымдағы қызмет пакеттері: ${summary}. Толық сипаттамасы каталогта қолжетімді — немесе жағдайыңызды жазыңыз, лайықты нұсқаны таңдап беремін.`;

          return {
            content,
            actions: buildFallbackActions(intent, locale),
            provider: this.name,
            model: "rule-catalog-v1",
          };
        }
      } catch {
        // Fall through to static reply if catalog read fails
      }
    }

    return {
      content: fallbackReply(intent === "file" ? "файл" : ownText, locale),
      actions: buildFallbackActions(intent, locale),
      provider: this.name,
      model: "rule-v1",
    };
  }
}
