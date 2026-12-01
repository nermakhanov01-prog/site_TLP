import { NextRequest } from "next/server";
import { ApiError, type ApiFieldErrors } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { submitLead } from "@/lib/leads";
import { getKzPhoneErrorMessage, isValidKzPhone } from "@/lib/phone";

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/lead:POST",
      rateLimit: {
        prefix: "lead",
        limit: 25,
        windowMs: 60_000,
        message: "Слишком много отправок. Подождите немного и попробуйте снова.",
      },
      body: { maxBytes: 65_536, requireObject: true },
      includeOkFalse: true,
    },
    async ({ body, requestId }) => {
      const data = body as Record<string, unknown>;
      const name = String(data.name || "").trim();
      const phone = String(data.phone || "").trim();
      const message = data.message ? String(data.message).trim() : undefined;
      const locale = String(data.locale || "ru");
      const source = String(data.source || "website");
      const answers =
        data.answers &&
        typeof data.answers === "object" &&
        !Array.isArray(data.answers)
          ? (data.answers as Record<string, string>)
          : undefined;
      const headerIdempotency = request.headers.get("idempotency-key");
      const idempotencyKey =
        typeof headerIdempotency === "string" && headerIdempotency.trim()
          ? headerIdempotency.trim()
          : typeof data.idempotencyKey === "string"
            ? data.idempotencyKey.trim()
            : undefined;

      const fieldErrors: ApiFieldErrors = {};
      const errLocale = locale === "kk" ? "kk" : "ru";
      if (!name) {
        fieldErrors.name = errLocale === "kk" ? "Атыңызды көрсетіңіз." : "Укажите имя.";
      }
      if (!isValidKzPhone(phone)) {
        fieldErrors.phone = getKzPhoneErrorMessage(errLocale);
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

      try {
        const result = await submitLead({
          name,
          phone,
          message,
          locale,
          source,
          answers,
          idempotencyKey,
        });

        return apiJsonOk(
          {
            ok: true,
            id: result.lead.id,
            status: "accepted",
            deliveryStatus: result.lead.delivery,
          },
          200,
          { requestId }
        );
      } catch (error) {
        if (error instanceof Error && error.message === "invalid_fields") {
          throw new ApiError(
            "invalid_fields",
            400,
            "Проверьте корректность имени и номера телефона."
          );
        }
        throw error;
      }
    }
  );
}
