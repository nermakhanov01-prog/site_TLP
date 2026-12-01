import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { deleteLead, isLeadStatus, updateLeadStatus } from "@/lib/leads";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Params) {
  return runApiRoute(
    request,
    {
      routeName: "api/leads/[id]:PATCH",
      rateLimit: {
        prefix: "admin-leads-write",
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

      if (!isLeadStatus(status)) {
        throw new ApiError("invalid_status", 400, "Некорректный статус заявки.", {
          fieldErrors: { status: "Укажите допустимый статус заявки." },
        });
      }

      try {
        const lead = await updateLeadStatus(id, status, { ifUpdatedAt });
        if (!lead) {
          throw new ApiError("not_found", 404, "Заявка не найдена.");
        }
        return apiJsonOk(lead, 200, { requestId });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Error && error.message === "conflict") {
          throw new ApiError(
            "conflict",
            409,
            "Статус заявки только что изменил другой сотрудник."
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
      routeName: "api/leads/[id]:DELETE",
      rateLimit: {
        prefix: "admin-leads-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
    },
    async ({ requestId }) => {
      const { id } = await params;
      const deleted = await deleteLead(id);
      if (!deleted) {
        throw new ApiError("not_found", 404, "Заявка не найдена.");
      }
      return apiJsonOk({ ok: true }, 200, { requestId });
    }
  );
}
