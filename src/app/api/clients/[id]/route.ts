import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { deleteClient } from "@/lib/clients";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: NextRequest, { params }: Params) {
  return runApiRoute(
    request,
    {
      routeName: "api/clients/[id]:DELETE",
      rateLimit: {
        prefix: "admin-clients-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
    },
    async ({ requestId }) => {
      const { id } = await params;
      const deleted = await deleteClient(id);
      if (!deleted) {
        throw new ApiError("not_found", 404, "Клиент не найден.");
      }
      return apiJsonOk({ ok: true }, 200, { requestId });
    }
  );
}
