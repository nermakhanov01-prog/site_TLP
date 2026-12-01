import { formatPrice } from "@/lib/products";
import { site } from "@/lib/site";
import { ATTACHMENT_HEADER, extractMessageText } from "../attachments";
import { AIAbortError } from "../errors";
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
        ? "Здравствуйте! Сейчас работает ограниченный автоответчик Turan Law Partners (полноценный AI-консультант временно недоступен). Могу дать базовую информацию по долгам, кредитам, банкротству и контактам юриста."
        : "Сәлеметсіз бе! Қазір Turan Law Partners шектеулі автожауап бергіші жұмыс істеп тұр (толық AI-кеңесші уақытша қолжетімсіз). Қарыз, несие, банкроттық және заңгер байланыстары бойынша негізгі ақпарат бере аламын.";
    case "file":
      return ru
        ? "Автоматический анализ прикреплённого файла сейчас недоступен — я не анализировал его содержимое. Опишите коротко суть документа текстом (сумма долга, банк, просрочка) или отправьте файл напрямую юристу в WhatsApp."
        : "Тіркелген файлды автоматты талдау қазір қолжетімсіз — мен оның мазмұнын оқыған жоқпын. Құжаттың негізгі мәнін мәтінмен жазыңыз (қарыз сомасы, банк, мерзімі өткен төлем) немесе файлды WhatsApp арқылы заңгерге жіберіңіз.";
    case "bankruptcy":
      return ru
        ? `Банкротство физлица в Казахстане возможно при соблюдении условий закона — это не универсальное решение для всех. Обычно сначала смотрим сумму долга, доход, имущество и просрочки. Можете пройти анкету на сайте (/ru/quiz) или записаться на консультацию: WhatsApp или ${site.phoneDisplay}.`
        : `Жеке тұлға банкроттығы заң шарттары орындалғанда ғана мүмкін — бәріне бірдей шешім емес. Алдымен қарыз сомасы, табыс, мүлік және мерзімі өткен төлемдерді қараймыз. Сауалнама (/kk/quiz) немесе кеңес: WhatsApp / ${site.phoneDisplay}.`;
    case "collectors":
      return ru
        ? "Если коллекторы давят незаконно — это можно фиксировать и останавливать в правовом поле. Не подписывайте сомнительные бумаги под давлением. Для разбора конкретной ситуации напишите юристу в WhatsApp или позвоните нам."
        : "Коллекторлар заңсыз қысым жасаса — мұны құқықтық тұрғыда тіркеп, тоқтатуға болады. Қысыммен күдікті құжатқа қол қоймаңыз. Нақты жағдайды талдау үшін заңгерге WhatsApp жазыңыз немесе қоңырау шалыңыз.";
    case "restructure":
      return ru
        ? "Реструктуризация часто помогает снизить платежи или изменить график через переговоры с банком/МФО. Для оценки нужны: сумма долга, число кредиторов и есть ли просрочка. Оставьте заявку через анкету (/ru/quiz) или напишите в WhatsApp."
        : "Қайта құрылымдау көбіне төлемді азайтуға немесе кестені өзгертуге көмектеседі. Қарыз сомасы, кредитор саны және мерзімі өткен төлем бар-жоғы керек. Сауалнама (/kk/quiz) толтырыңыз немесе WhatsApp жазыңыз.";
    case "price":
      return ru
        ? "Стоимость зависит от услуги: консультация, переговоры, защита от коллекторов или банкротство. Актуальные пакеты смотрите в разделе «Пакеты услуг» (/ru/shop) или уточните у юриста."
        : "Баға қызметке байланысты: кеңес, келіссөз, коллектордан қорғау немесе банкроттық. Ағымдағы пакеттер «Қызмет пакеттері» (/kk/shop) бөлімінде немесе заңгерден нақтылаңыз.";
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
        ? "По долгам обычно есть несколько путей: переговоры с банком, реструктуризация, защита от коллекторов или, в ряде случаев, банкротство. Для точного разбора вашей ситуации пройдите анкету (/ru/quiz) или напишите юристу в WhatsApp."
        : "Қарыз бойынша әдетте бірнеше жол бар: банкпен келіссөз, қайта құрылымдау, коллектордан қорғау немесе кейде банкроттық. Нақты жағдайыңызды талдау үшін сауалнамадан өтіңіз (/kk/quiz) немесе WhatsApp жазыңыз.";
    default:
      return ru
        ? `Сейчас отвечает ограниченный автоответчик Turan Law Partners (не полноценный AI). По вопросам кредитов, долгов и юридической защиты вы можете позвонить ${site.phoneDisplay}, написать в WhatsApp или пройти анкету /ru/quiz.`
        : `Қазір Turan Law Partners шектеулі автожауап бергіші жауап беруде (толық AI емес). Несие, қарыз және заң қорғауы бойынша ${site.phoneDisplay} нөміріне қоңырау шалыңыз, WhatsApp жазыңыз немесе /kk/quiz сауалнамасынан өтіңіз.`;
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
  return [whatsappAction, quizAction];
}

function hasAnyUserAttachment(
  content: Extract<AIProviderGenerateInput["messages"][number], { role: "user" }>["content"]
): boolean {
  if (Array.isArray(content)) {
    if (content.some((p) => p.type === "image_url" || p.type === "file")) {
      return true;
    }
  }
  return extractMessageText(content).includes(ATTACHMENT_HEADER);
}

export class RuleFallbackProvider implements AIProvider {
  readonly name = "fallback";

  isAvailable(): boolean {
    return true;
  }

  async generate(
    input: AIProviderGenerateInput
  ): Promise<AIProviderGenerateOutput> {
    if (input.signal?.aborted) {
      throw new AIAbortError();
    }

    const locale = input.context.locale;
    const ru = locale !== "kk";

    // Inspect tool outcomes from this turn (if primary LLM failed during summarization
    // after executing one or more tools). Never claim success without confirmed persistence!
    const recentToolMsgs = input.messages.filter(
      (m): m is Extract<typeof m, { role: "tool" }> => m.role === "tool"
    );

    if (recentToolMsgs.length > 0) {
      const confirmedParts: string[] = [];
      const failedParts: string[] = [];

      for (const toolMsg of recentToolMsgs) {
        try {
          const parsed = JSON.parse(toolMsg.content) as {
            ok?: boolean;
            error?: string;
            data?: Record<string, unknown>;
          };

          if (toolMsg.name === "create_consultation_lead") {
            const leadId =
              typeof parsed.data?.leadId === "string" && parsed.data.leadId
                ? parsed.data.leadId
                : "";
            if (parsed.ok && parsed.data?.submitted === true && leadId) {
              confirmedParts.push(
                ru
                  ? `Спасибо, ${String(parsed.data.name || "")}! Ваша заявка принята. Юрист свяжется с вами по номеру ${String(parsed.data.phone || "")} в ближайшее время.`
                  : `Рақмет, ${String(parsed.data.name || "")}! Өтініміңіз қабылданды. Заңгер жақын арада ${String(parsed.data.phone || "")} нөміріне хабарласады.`
              );
            } else {
              failedParts.push(
                ru
                  ? `Заявку оформить не удалось. Пожалуйста, повторите попытку или свяжитесь с нами в WhatsApp / по телефону ${site.phoneDisplay}.`
                  : `Өтінімді тіркеу мүмкін болмады. Қайталап көріңіз немесе WhatsApp / ${site.phoneDisplay} арқылы хабарласыңыз.`
              );
            }
            continue;
          }

          if (toolMsg.name === "create_service_order") {
            const orderId =
              typeof parsed.data?.orderId === "string" && parsed.data.orderId
                ? parsed.data.orderId
                : "";
            if (parsed.ok && parsed.data?.created === true && orderId) {
              const total = String(parsed.data.formattedTotal || "");
              confirmedParts.push(
                ru
                  ? `Ваш заказ принят${total ? ` (сумма: ${total})` : ""}. Наш специалист свяжется с вами для подтверждения деталей.`
                  : `Тапсырысыңыз қабылданды${total ? ` (сомасы: ${total})` : ""}. Маманымыз нақтылау үшін сізбен хабарласады.`
              );
            } else {
              failedParts.push(
                ru
                  ? `Заказ оформить не удалось. Пожалуйста, оформите его через раздел «Пакеты услуг» или напишите в WhatsApp.`
                  : `Тапсырысты рәсімдеу мүмкін болмады. «Қызмет пакеттері» бөлімі арқылы немесе WhatsApp арқылы хабарласыңыз.`
              );
            }
            continue;
          }

          if (!parsed.ok) {
            failedParts.push(
              ru
                ? "Часть запроса не удалось выполнить автоматически."
                : "Сұраудың бір бөлігін автоматты орындау мүмкін болмады."
            );
          }
        } catch {
          failedParts.push(
            ru
              ? "Не удалось обработать результат операции."
              : "Операция нәтижесін өңдеу мүмкін болмады."
          );
        }
      }

      if (confirmedParts.length > 0 || failedParts.length > 0) {
        const combined = [...confirmedParts, ...failedParts].join(" ");
        return {
          content: combined,
          actions:
            failedParts.length > 0
              ? buildFallbackActions("contact", locale)
              : undefined,
          provider: this.name,
          model: "rule-tool-recovery",
          fallbackUsed: true,
        };
      }
    }

    const lastUser = [...input.messages]
      .reverse()
      .find(
        (m): m is Extract<typeof m, { role: "user" }> => m.role === "user"
      );
    const hasAttachment = lastUser ? hasAnyUserAttachment(lastUser.content) : false;

    // Never simulate document or image analysis when falling back to rule-based replies.
    if (hasAttachment) {
      return {
        content: fallbackReply("файл", locale),
        actions: buildFallbackActions("file", locale),
        provider: this.name,
        model: "rule-v1",
        fallbackUsed: true,
      };
    }

    const lastText = lastUser ? extractMessageText(lastUser.content) : "";
    const intent = detectIntent(lastText);

    if (intent === "price") {
      try {
        const products = await loadActiveCatalog();
        if (products.length > 0) {
          const summary = products
            .slice(0, 4)
            .map((p) => `${p.title} — ${formatPrice(p.price, p.currency)}`)
            .join("; ");
          const content = ru
            ? `Актуальные услуги и продукты из каталога: ${summary}. Подробное описание доступно в разделе «Пакеты услуг» — для индивидуального подбора напишите юристу.`
            : `Каталогтағы ағымдағы қызмет пакеттері: ${summary}. Толық сипаттамасы «Қызмет пакеттері» бөлімінде — жеке таңдау үшін заңгерге жазыңыз.`;

          return {
            content,
            actions: buildFallbackActions(intent, locale),
            provider: this.name,
            model: "rule-catalog-v1",
            fallbackUsed: true,
          };
        }
      } catch {
        // Fall through to static reply if catalog read fails in fallback mode
      }
    }

    return {
      content: fallbackReply(lastText, locale),
      actions: buildFallbackActions(intent, locale),
      provider: this.name,
      model: "rule-v1",
      fallbackUsed: true,
    };
  }
}
