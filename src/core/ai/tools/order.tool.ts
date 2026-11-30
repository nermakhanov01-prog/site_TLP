import {
  claimOrderTelegramNotification,
  createOrder,
  releaseOrderTelegramClaim,
  type OrderChannel,
} from "@/lib/orders";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { formatPrice } from "@/lib/products";
import { rateLimit } from "@/lib/rate-limit";
import { site } from "@/lib/site";
import { notifyTelegramOptional } from "@/lib/telegram";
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
        description: "Казахстанский мобильный номер клиента (+7 7XX XXX XX XX)",
      },
      productId: {
        type: "string",
        description: "ID выбранного пакета услуг из каталога (например p1, p3, p5)",
      },
      qty: {
        type: "integer",
        description: "Количество (по умолчанию 1)",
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
    const qty = Math.max(1, Math.min(20, Math.floor(Number(args.qty) || 1)));
    const channel: OrderChannel =
      args.preferredChannel === "telegram" ? "telegram" : "whatsapp";
    const ru = context.locale !== "kk";

    if (!customerName || customerName.length < 2 || !isValidKzPhone(customerPhone)) {
      return {
        data: {
          created: false,
          error: "invalid_customer_details",
          instruction:
            "Проверьте, что указаны имя клиента и полный казахстанский номер (+7 7XX XXX XX XX — ровно 11 цифр).",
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
    // 5-minute idempotency window: if user immediately follows up with "лучше в Telegram",
    // `createOrder` updates the channel on the existing order instead of duplicating it.
    const timeBucket = Math.floor(Date.now() / (5 * 60_000));
    const idempotencyKey = `ai-order:${context.sessionId || "anon"}:${phoneKey}:${productId}:${qty}:${timeBucket}`;

    let order;
    try {
      order = await createOrder({
        customerName,
        customerPhone,
        channel,
        idempotencyKey,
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
              "Пакет с таким productId не найден или неактивен. Вызовите get_service_packages и укажите точный id из списка.",
          },
        };
      }
      throw error;
    }

    const totalFormatted = formatPrice(order.total, order.currency);

    // Cross-process atomic deduplication via SQLite `telegram_notified_at`
    if (claimOrderTelegramNotification(order.id)) {
      const sent = await notifyTelegramOptional([
        `Новый заказ #${order.id} из AI-чата (${order.channel})`,
        `Клиент: ${order.customerName} (${order.customerPhone})`,
        `Услуга: ${order.items.map((i) => `${i.title} ×${i.qty}`).join(", ")}`,
        `Сумма: ${totalFormatted}`,
      ]);
      // Keep the claim only after a successful send; otherwise allow a retry.
      if (!sent) releaseOrderTelegramClaim(order.id);
    }

    return {
      data: {
        created: true,
        orderId: order.id,
        channel: order.channel,
        items: order.items,
        total: order.total,
        formattedTotal: totalFormatted,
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
