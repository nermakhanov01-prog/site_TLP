import { submitLead } from "@/lib/leads";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { rateLimit } from "@/lib/rate-limit";
import { site } from "@/lib/site";
import { notifyTelegramOptional } from "@/lib/telegram";
import { defineTool } from "../registry";

export { notifyTelegramOptional };

type LeadToolArgs = {
  name?: string;
  phone?: string;
  summary?: string;
  debtAmount?: string;
};

export const leadTool = defineTool<LeadToolArgs>({
  name: "create_consultation_lead",
  description:
    "Создаёт заявку на консультацию юриста (сохраняет в CRM и отправляет лид в Bitrix24). Вызывать ТОЛЬКО когда клиент сам сообщил имя и номер телефона.",
  promptHint: {
    ru: "когда клиент сообщил своё имя и телефон для связи/консультации. Никогда не выдумывай имя или номер телефона и не вызывай повторно, если заявка уже создана в диалоге.",
    kk: "клиент өз атын және нақты телефон нөмірін жазған кезде бірден өтінім жіберу үшін шақыр (деректерді ойдан шығарма).",
  },
  maxCallsPerTurn: 1,
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "Имя клиента",
      },
      phone: {
        type: "string",
        description:
          "Казахстанский мобильный номер клиента (например +7 707 123 45 67 или 87071234567)",
      },
      summary: {
        type: "string",
        description:
          "Краткое резюме ситуации клиента (кредиторы, просрочка, суть вопроса)",
      },
      debtAmount: {
        type: "string",
        description: "Примерная сумма долга, если клиент её называл",
      },
    },
    required: ["name", "phone"],
  },
  async execute(args, context) {
    const name = String(args.name || "").trim().slice(0, 100);
    const phone = String(args.phone || "").trim().slice(0, 32);
    const summary = args.summary
      ? String(args.summary).trim().slice(0, 1500)
      : undefined;
    const debtAmount = args.debtAmount
      ? String(args.debtAmount).trim().slice(0, 120)
      : undefined;

    if (!name || name.length < 2) {
      return {
        data: {
          submitted: false,
          error: "missing_name",
          instruction: "Попросите клиента указать имя для оформления заявки.",
        },
      };
    }

    if (!isValidKzPhone(phone)) {
      return {
        data: {
          submitted: false,
          error: "invalid_kz_phone",
          instruction:
            "Номер телефона некорректен (возможно, пропущена цифра). Попросите полный казахстанский мобильный номер в формате +7 7XX XXX XX XX.",
        },
      };
    }

    const phoneKey = normalizePhoneKey(phone);
    // 5-minute idempotency window per session + phone prevents duplicate leads across chat turns
    const timeBucket = Math.floor(Date.now() / (5 * 60_000));
    const idempotencyKey = `ai-lead:${context.sessionId || "anon"}:${phoneKey}:${timeBucket}`;

    if (context.sessionId) {
      const check = rateLimit(`ai-lead:${context.sessionId}`, 6, 60_000);
      if (!check.ok) {
        return {
          data: {
            submitted: false,
            error: "rate_limited",
            instruction: `Превышен лимит отправки заявок в чате. НЕ сообщайте, что заявка принята — предложите клиенту написать напрямую в WhatsApp (${site.whatsapp}) или позвонить по номеру ${site.phoneDisplay}.`,
          },
        };
      }
    }

    const answers: Record<string, string> = {};
    if (debtAmount) answers["Сумма долга"] = debtAmount;

    const result = await submitLead({
      name,
      phone,
      message: summary,
      locale: context.locale,
      source: `ai-chat (${context.channel})`,
      answers: Object.keys(answers).length > 0 ? answers : undefined,
      idempotencyKey,
    });

    return {
      data: {
        submitted: true,
        leadId: result.lead.id,
        deliveryMode: result.mode,
        alreadySubmitted: result.replayed,
        name: result.lead.name,
        phone: result.lead.phone,
      },
    };
  },
});
