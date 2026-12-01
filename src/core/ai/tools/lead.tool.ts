import { submitLead } from "@/lib/leads";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { rateLimit } from "@/lib/rate-limit";
import { site } from "@/lib/site";
import { logSafeAIDiagnostic } from "../errors";
import { defineTool } from "../registry";

type LeadToolArgs = {
  name?: string;
  phone?: string;
  summary?: string;
  debtAmount?: string;
};

export const leadTool = defineTool<LeadToolArgs>({
  name: "create_consultation_lead",
  description:
    "Регистрирует заявку на консультацию юриста (надёжно сохраняет локально и ставит доставку в очередь интеграций). Вызывать ТОЛЬКО когда клиент сам сообщил имя и номер телефона.",
  promptHint: {
    ru: "когда клиент сообщил своё имя и телефон для связи/консультации. Никогда не выдумывай имя или номер телефона и не вызывай повторно, если заявка уже принята в диалоге.",
    kk: "клиент өз атын және нақты телефон нөмірін жазған кезде өтінімді тіркеу үшін шақыр (деректерді ойдан шығарма).",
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
          "Казахстанский номер клиента — мобильный или городской (например +7 707 123 45 67 или +7 727 300 00 00)",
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
            "Номер телефона некорректен (возможно, пропущена цифра). Попросите полный казахстанский номер в формате +7 7XX XXX XX XX (11 цифр, мобильный или городской).",
        },
      };
    }

    const phoneKey = normalizePhoneKey(phone);
    // Idempotency key: uses stable turnId if no session, or session + phone + 5-min window
    // (anchored to client turn timestamp when retried) to prevent duplicate leads on retries or repeats.
    const rawAnchor = Number(context.metadata?.turnTimestampMs);
    const anchorMs =
      Number.isFinite(rawAnchor) && rawAnchor > 0 ? rawAnchor : Date.now();
    const timeBucket = Math.floor(anchorMs / (5 * 60_000));
    const idempotencyKey = context.sessionId
      ? `ai-lead:${context.sessionId}:${phoneKey}:${timeBucket}`
      : context.turnId
        ? `ai-lead:turn:${context.turnId}:${phoneKey}`
        : `ai-lead:anon:${phoneKey}:${timeBucket}`;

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

    let result: Awaited<ReturnType<typeof submitLead>>;
    try {
      result = await submitLead({
        name,
        phone,
        message: summary,
        locale: context.locale,
        source: `ai-chat (${context.channel})`,
        answers: Object.keys(answers).length > 0 ? answers : undefined,
        idempotencyKey,
      });
    } catch (error) {
      logSafeAIDiagnostic("tool:create_consultation_lead", error);
      return {
        data: {
          submitted: false,
          error: "storage_failed",
          instruction: `Не удалось сохранить заявку в системе. НЕ сообщайте клиенту, что заявка принята — извинитесь, предложите повторить чуть позже или написать напрямую в WhatsApp (${site.whatsapp}) / позвонить ${site.phoneDisplay}.`,
        },
      };
    }

    if (!result?.lead?.id) {
      return {
        data: {
          submitted: false,
          error: "storage_unconfirmed",
          instruction: `Сохранение заявки не подтверждено. НЕ сообщайте клиенту, что заявка принята — предложите связаться через WhatsApp (${site.whatsapp}) или по телефону ${site.phoneDisplay}.`,
        },
      };
    }

    const crmDelivered =
      result.lead.delivery === "delivered" || result.lead.delivery === "bitrix";

    return {
      data: {
        submitted: true,
        leadId: result.lead.id,
        deliveryStatus: result.lead.delivery,
        crmDelivered,
        alreadySubmitted: result.replayed,
        name: result.lead.name,
        phone: result.lead.phone,
        instruction:
          "Сообщите клиенту, что заявка принята и юрист свяжется с ним. Не утверждайте, что заявка уже доставлена во внешнюю CRM, пока crmDelivered !== true.",
      },
    };
  },
});
