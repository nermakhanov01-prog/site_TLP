import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { deleteOrder, isOrderStatus, updateOrderStatus } from "@/lib/orders";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Params) {
  return runApiRoute(
    request,
    {
      routeName: "api/orders/[id]:PATCH",
      rateLimit: {
        prefix: "admin-orders-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
      body: { maxBytes: 16_384, requireObject: true },
    },
    async ({ body, requestId }) => {
      const data = body as Record<string, unknown>;
      const { id } = await params;
      const status = data.status;
      const ifUpdatedAt =
        typeof data.ifUpdatedAt === "string" ? data.ifUpdatedAt : undefined;

      if (!isOrderStatus(status)) {
        throw new ApiError("invalid_status", 400, "Некорректный статус заказа.", {
          fieldErrors: { status: "Укажите допустимый статус заказа." },
        });
      }

      try {
        const order = await updateOrderStatus(id, status, { ifUpdatedAt });
        if (!order) {
          throw new ApiError("not_found", 404, "Заказ не найден.");
        }
        return apiJsonOk(order, 200, { requestId });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Error && error.message === "conflict") {
          throw new ApiError(
            "conflict",
            409,
            "Статус заказа только что изменил другой сотрудник."
          );
        }
        throw error;
      }
    }
  );
}

export async function DELETE(request: NextRequest, { params }: Params) {
  return runApiRoute(
    request,
    {
      routeName: "api/orders/[id]:DELETE",
      rateLimit: {
        prefix: "admin-orders-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
    },
    async ({ requestId }) => {
      const { id } = await params;
      try {
        const deleted = await deleteOrder(id);
        if (!deleted) {
          throw new ApiError("not_found", 404, "Заказ не найден.");
        }
        return apiJsonOk({ ok: true }, 200, { requestId });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Error && error.message === "has_invoices") {
          throw new ApiError(
            "has_invoices",
            409,
            "По заказу есть связанные счета (включая черновики и аннулированные). Удалите черновики или переведите заказ в статус «Отменён»."
          );
        }
        throw error;
      }
    }
  );
}
