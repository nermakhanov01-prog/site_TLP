import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import {
  getOutboxTaskDetail,
  OutboxActionConflictError,
} from "@/lib/integrations/outbox";
import {
  getDefaultOutboxWorker,
  type ManualTaskAction,
} from "@/lib/integrations/worker";
import { resolveClientIp } from "@/lib/rate-limit";

const VALID_ACTIONS = new Set<ManualTaskAction>([
  "retry",
  "reconcile",
  "force_retry",
  "mark_delivered",
]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/integrations/[id]/retry:POST",
      rateLimit: {
        prefix: "admin-integrations-mutate",
        limit: 30,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
      body: { maxBytes: 4096, optional: true, requireObject: true },
      onUnauthorized: ({ ip, requestId }) => {
        console.warn(
          "[admin:integrations:unauthorized]",
          JSON.stringify({
            method: "POST",
            path: "/api/admin/integrations/[id]/retry",
            ip,
            requestId,
            at: new Date().toISOString(),
          })
        );
      },
    },
    async ({ body, requestId }) => {
      const { id } = await context.params;
      const clientIp = resolveClientIp(request);
      const parsed = (body ?? {}) as Record<string, unknown>;

      let action: ManualTaskAction = "retry";
      let externalId: string | undefined;

      if (parsed.action !== undefined) {
        if (
          typeof parsed.action !== "string" ||
          !VALID_ACTIONS.has(parsed.action as ManualTaskAction)
        ) {
          throw new ApiError(
            "invalid_action",
            400,
            "Недопустимое действие для задачи интеграции.",
            { fieldErrors: { action: "Укажите допустимое действие." } }
          );
        }
        action = parsed.action as ManualTaskAction;
      }

      if (typeof parsed.externalId === "string" && parsed.externalId.trim()) {
        externalId = parsed.externalId.trim().slice(0, 120);
      }

      try {
        const worker = getDefaultOutboxWorker();
        const updatedTask = await worker.executeManualAction({
          id,
          action,
          externalId,
        });
        const detail = getOutboxTaskDetail(id);

        console.info(
          "[admin:integrations:audit]",
          JSON.stringify({
            requestId,
            action,
            outboxId: id,
            destination: updatedTask.destination,
            entityId: updatedTask.entityId,
            resultingStatus: updatedTask.status,
            externalId: updatedTask.externalId,
            ip: clientIp,
            at: new Date().toISOString(),
          })
        );

        return apiJsonOk(
          {
            ok: true,
            task: detail?.task ?? updatedTask,
            attempts: detail?.attempts ?? [],
          },
          200,
          { requestId }
        );
      } catch (error) {
        if (error instanceof OutboxActionConflictError) {
          console.info(
            "[admin:integrations:audit]",
            JSON.stringify({
              requestId,
              action,
              outboxId: id,
              rejectedCode: error.code,
              ip: clientIp,
              at: new Date().toISOString(),
            })
          );
        }
        throw error;
      }
    }
  );
}
