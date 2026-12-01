import { NextRequest } from "next/server";
import { ApiError, type ApiFieldErrors } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { createOrder, getOrders, type OrderChannel } from "@/lib/orders";
import { getKzPhoneErrorMessage, isValidKzPhone } from "@/lib/phone";

export async function GET(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/orders:GET",
      rateLimit: {
        prefix: "admin-orders-read",
        limit: 120,
        windowMs: 60_000,
      },
      requireAdmin: true,
    },
    async ({ requestId }) => {
      return apiJsonOk(await getOrders(), 200, { requestId });
    }
  );
}

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/orders:POST",
      rateLimit: {
        prefix: "orders",
        limit: 30,
        windowMs: 60_000,
        message: "Слишком много попыток оформления заказа. Подождите минуту.",
      },
      body: { maxBytes: 65_536, requireObject: true },
    },
    async ({ body, requestId }) => {
      const data = body as Record<string, unknown>;
      const customerName = String(data.customerName || "").trim();
      const customerPhone = String(data.customerPhone || "").trim();
      const channel: OrderChannel =
        data.channel === "telegram" ? "telegram" : "whatsapp";
      const rawItems = Array.isArray(data.items) ? data.items : [];
      const headerIdempotency = request.headers.get("idempotency-key");
      const idempotencyKey =
        typeof headerIdempotency === "string" && headerIdempotency.trim()
          ? headerIdempotency.trim()
          : typeof data.idempotencyKey === "string"
            ? data.idempotencyKey.trim()
            : undefined;

      let expectedTotal: number | undefined;
      if (data.expectedTotal !== undefined && data.expectedTotal !== null) {
        if (
          typeof data.expectedTotal !== "number" ||
          !Number.isFinite(data.expectedTotal) ||
          data.expectedTotal < 0
        ) {
          throw new ApiError(
            "invalid_expected_total",
            400,
            "Некорректная ожидаемая сумма заказа.",
            { fieldErrors: { expectedTotal: "Укажите корректную неотрицательную сумму." } }
          );
        }
        expectedTotal = data.expectedTotal;
      }
      const expectedCurrency =
        typeof data.expectedCurrency === "string"
          ? data.expectedCurrency
          : undefined;

      const errLocale = data.locale === "kk" ? "kk" : "ru";
      const fieldErrors: ApiFieldErrors = {};
      if (!customerName) {
        fieldErrors.customerName =
          errLocale === "kk" ? "Атыңызды көрсетіңіз." : "Укажите имя.";
      }
      if (!isValidKzPhone(customerPhone)) {
        fieldErrors.customerPhone = getKzPhoneErrorMessage(errLocale);
      }
      if (Object.keys(fieldErrors).length > 0) {
        throw new ApiError(
          "invalid_fields",
          400,
          errLocale === "kk"
            ? "Атыңыз бен телефон нөмірінің дұрыстығын тексеріңіз."
            : "Проверьте корректность имени и номера телефона.",
          { fieldErrors }
        );
      }

      if (rawItems.length === 0) {
        throw new ApiError("empty_items", 400, "Корзина пуста.", {
          fieldErrors: { items: "Добавьте хотя бы одну услугу." },
        });
      }

      const parsedItems = rawItems.map((item: unknown) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new ApiError(
            "invalid_fields",
            400,
            "Некорректный формат позиции заказа.",
            { fieldErrors: { items: "Каждая позиция должна быть объектом." } }
          );
        }
        const obj = item as Record<string, unknown>;
        const rawQty = obj.qty;
        if (
          typeof rawQty !== "number" ||
          !Number.isFinite(rawQty) ||
          !Number.isInteger(rawQty) ||
          rawQty <= 0
        ) {
          throw new ApiError(
            "invalid_qty",
            400,
            "Количество должно быть целым положительным числом.",
            { fieldErrors: { items: "Укажите целое количество от 1 до 20." } }
          );
        }
        return {
          productId: String(obj.productId || obj.id || ""),
          qty: rawQty,
        };
      });

      try {
        const order = await createOrder({
          customerName,
          customerPhone,
          channel,
          idempotencyKey,
          expectedTotal,
          expectedCurrency,
          strictItems: true,
          items: parsedItems,
        });

        return apiJsonOk(order, 201, { requestId });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (
          message === "empty_items" ||
          message === "invalid_customer" ||
          message === "invalid_fields" ||
          message === "invalid_qty" ||
          message === "qty_limit_exceeded" ||
          message === "invalid_expected_total" ||
          message === "too_many_items" ||
          message === "mixed_currency"
        ) {
          const publicMessages: Record<string, string> = {
            empty_items: "Корзина пуста.",
            invalid_customer: "Проверьте корректность имени и номера телефона.",
            invalid_fields: "Проверьте корректность полей заказа.",
            invalid_qty: "Количество по позиции должно быть целым положительным числом.",
            qty_limit_exceeded: "Превышено допустимое количество по одной позиции заказа.",
            invalid_expected_total: "Некорректная ожидаемая сумма заказа.",
            too_many_items: "Превышено максимальное количество позиций в заказе.",
            mixed_currency:
              "В одном заказе можно оформить услуги только в одной валюте.",
          };
          throw new ApiError(message, 400, publicMessages[message]);
        }
        if (message === "unavailable_items" || message === "price_changed") {
          throw new ApiError(
            message,
            409,
            message === "price_changed"
              ? "Стоимость услуг обновилась. Проверьте актуальную сумму и подтвердите заказ."
              : "Часть выбранных услуг больше недоступна."
          );
        }
        throw error;
      }
    }
  );
}
