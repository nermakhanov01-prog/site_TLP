import {
  createOrder,
  type OrderChannel,
} from "@/lib/orders";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { formatPrice } from "@/lib/products";
import { rateLimit } from "@/lib/rate-limit";
import { site } from "@/lib/site";
import { logSafeAIDiagnostic } from "../errors";
import { defineTool } from "../registry";

type OrderToolArgs = {
  customerName?: string;
  customerPhone?: string;
  productId?: string;
  qty?: number;
  preferredChannel?: "whatsapp" | "telegram";
};

export const orderTool = defineTool<OrderToolArgs>({
  name: "create_service_order",
  description:
    "Оформляет заказ на конкретный пакет услуг или продукт из каталога. Вызывать ТОЛЬКО когда клиент выбрал пакет и сообщил имя и телефон.",
  promptHint: {
    ru: "когда клиент хочет оформить конкретный пакет услуг и сообщил имя и телефон.",
    kk: "клиент нақты пакетті таңдап, аты мен телефонын берген кезде тапсырыс рәсімдеу үшін шақыр.",
  },
  maxCallsPerTurn: 1,
  parameters: {
    type: "object",
    properties: {
      customerName: {
        type: "string",
        description: "Имя клиента",
      },
      customerPhone: {
        type: "string",
        description: "Казахстанский номер клиента — мобильный или городской (+7 7XX XXX XX XX)",
      },
      productId: {
        type: "string",
        description: "ID выбранного пакета услуг из каталога (например p1, p3, p5)",
      },
      qty: {
        type: "integer",
        description: "Целое количество от 1 до 20 (по умолчанию 1)",
      },
      preferredChannel: {
        type: "string",
        enum: ["whatsapp", "telegram"],
        description: "Предпочтительный мессенджер для связи (по умолчанию whatsapp)",
      },
    },
    required: ["customerName", "customerPhone", "productId"],
  },
  async execute(args, context) {
    const customerName = String(args.customerName || "").trim().slice(0, 100);
    const customerPhone = String(args.customerPhone || "").trim().slice(0, 32);
    const productId = String(args.productId || "").trim().slice(0, 64);
    const rawQty = args.qty === undefined ? 1 : Number(args.qty);
    if (!Number.isFinite(rawQty) || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > 20) {
      return {
        data: {
          created: false,
          error: "invalid_qty",
          instruction:
            "Количество должно быть целым числом от 1 до 20. Уточните корректное количество у клиента и НЕ сообщайте, что заказ оформлен.",
        },
      };
    }
    const qty = rawQty;
    const channel: OrderChannel =
      args.preferredChannel === "telegram" ? "telegram" : "whatsapp";
    const ru = context.locale !== "kk";

    if (!customerName || customerName.length < 2 || !isValidKzPhone(customerPhone)) {
      return {
        data: {
          created: false,
          error: "invalid_customer_details",
          instruction:
            "Проверьте, что указаны имя клиента и полный казахстанский номер (+7 7XX XXX XX XX — ровно 11 цифр, мобильный или городской).",
        },
      };
    }

    if (!productId) {
      return {
        data: {
          created: false,
          error: "missing_product_id",
          instruction:
            "Сначала уточните пакет услуг через get_service_packages.",
        },
      };
    }

    if (context.sessionId) {
      const check = rateLimit(`ai-order:${context.sessionId}`, 6, 60_000);
      if (!check.ok) {
        return {
          data: {
            created: false,
            error: "rate_limited",
            instruction: `Превышен лимит создания заказов в чате. НЕ сообщайте, что заказ принят — предложите клиенту оформить заказ через корзину на сайте или написать в WhatsApp (${site.whatsapp}).`,
          },
        };
      }
    }

    const phoneKey = normalizePhoneKey(customerPhone);
    // 5-minute idempotency window (anchored to original turn timestamp on retries)
    const rawAnchor = Number(context.metadata?.turnTimestampMs);
    const anchorMs =
      Number.isFinite(rawAnchor) && rawAnchor > 0 ? rawAnchor : Date.now();
    const timeBucket = Math.floor(anchorMs / (5 * 60_000));
    const idempotencyKey = context.sessionId
      ? `ai-order:${context.sessionId}:${phoneKey}:${productId}:${qty}:${timeBucket}`
      : context.turnId
        ? `ai-order:turn:${context.turnId}:${phoneKey}:${productId}:${qty}`
        : `ai-order:anon:${phoneKey}:${productId}:${qty}:${timeBucket}`;

    let order: Awaited<ReturnType<typeof createOrder>>;
    try {
      order = await createOrder({
        customerName,
        customerPhone,
        channel,
        idempotencyKey,
        strictItems: true,
        items: [{ productId, qty }],
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "order_failed";
      if (code === "empty_items" || code === "unavailable_items") {
        return {
          data: {
            created: false,
            error: "unknown_or_inactive_product",
            instruction:
              "Пакет с таким productId не найден или неактивен. Вызовите get_service_packages и укажите точный id из списка. НЕ сообщайте, что заказ оформлен.",
          },
        };
      }
      if (
        code === "invalid_qty" ||
        code === "qty_limit_exceeded" ||
        code === "mixed_currency" ||
        code === "too_many_items"
      ) {
        return {
          data: {
            created: false,
            error: code,
            instruction:
              "Недопустимые параметры заказа (количество, лимит позиций или разные валюты). НЕ сообщайте клиенту, что заказ оформлен — уточните детали.",
          },
        };
      }
      logSafeAIDiagnostic("tool:create_service_order", error);
      return {
        data: {
          created: false,
          error: "storage_failed",
          instruction: `Не удалось сохранить заказ в системе. НЕ сообщайте клиенту, что заказ оформлен — предложите оформить через сайт или написать в WhatsApp (${site.whatsapp}).`,
        },
      };
    }

    if (!order?.id) {
      return {
        data: {
          created: false,
          error: "storage_unconfirmed",
          instruction: `Сохранение заказа не подтверждено. НЕ сообщайте клиенту, что заказ оформлен — предложите оформить через сайт или WhatsApp (${site.whatsapp}).`,
        },
      };
    }

    const totalFormatted = formatPrice(order.total, order.currency);

    return {
      data: {
        created: true,
        orderId: order.id,
        channel: order.channel,
        items: order.items,
        total: order.total,
        formattedTotal: totalFormatted,
        instruction:
          "Подтвердите клиенту, что заказ сохранён (укажите сумму), и сообщите, что специалист свяжется для уточнения деталей.",
      },
      actions: [
        {
          id: `wa-order-${order.id}`,
          label: ru ? "Написать юристу в WhatsApp" : "WhatsApp арқылы жазу",
          href: site.whatsapp,
          external: true,
          variant: "primary",
        },
      ],
    };
  },
});
