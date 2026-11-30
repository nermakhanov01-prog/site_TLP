import { getLeadById, type LeadStatus } from "@/lib/leads";
import { PdfError } from "../errors";
import type { PdfProviderResult } from "../registry";
import type { LeadBriefPdfRequest, PdfNormalizedOptions } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/providers/lead-brief.provider.ts is server-only");
}

export type LeadBriefExtraAnswer = {
  label: string;
  value: string;
};

export type LeadBriefPdfData = {
  id: string;
  createdAt: string;
  source: string;
  status: LeadStatus;
  leadLocale: string;
  customerName?: string;
  customerPhone?: string;
  message?: string;
  debtAmount?: string;
  creditors?: string;
  overdue?: string;
  employment?: string;
  goal?: string;
  extraAnswers: LeadBriefExtraAnswer[];
};

const DEBT_KEYS = new Set(["debt_amount", "Сумма долга", "debt"]);
const CREDITORS_KEYS = new Set(["creditors", "Кредиторы"]);
const OVERDUE_KEYS = new Set(["overdue", "Просрочка"]);
const EMPLOYMENT_KEYS = new Set(["income", "employment", "Доход"]);
const GOAL_KEYS = new Set(["goal", "Цель"]);

export async function loadLeadBriefPdfData(
  request: LeadBriefPdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<LeadBriefPdfData>> {
  const lead = await getLeadById(request.source.id);
  if (!lead) {
    throw new PdfError("not_found", 404, "Заявка не найдена");
  }

  // Strictly omit technical fields (delivery, deliveryError, idempotencyKey, telegramNotifiedAt)
  const data: LeadBriefPdfData = {
    id: lead.id,
    createdAt: lead.createdAt,
    source: lead.source || "website",
    status: lead.status,
    leadLocale: lead.locale === "kk" ? "kk" : "ru",
    extraAnswers: [],
  };

  if (options.showCustomer && lead.name.trim()) {
    data.customerName = lead.name.trim();
  }
  if (options.showCustomerPhone && lead.phone.trim()) {
    data.customerPhone = lead.phone.trim();
  }
  if (lead.message && lead.message.trim()) {
    data.message = lead.message.trim();
  }

  if (lead.answers) {
    for (const [key, rawValue] of Object.entries(lead.answers)) {
      const value =
        typeof rawValue === "string"
          ? rawValue.trim()
          : rawValue == null
            ? ""
            : String(rawValue).trim();
      if (!value) continue;

      if (DEBT_KEYS.has(key) && !data.debtAmount) {
        data.debtAmount = value;
      } else if (CREDITORS_KEYS.has(key) && !data.creditors) {
        data.creditors = value;
      } else if (OVERDUE_KEYS.has(key) && !data.overdue) {
        data.overdue = value;
      } else if (EMPLOYMENT_KEYS.has(key) && !data.employment) {
        data.employment = value;
      } else if (GOAL_KEYS.has(key) && !data.goal) {
        data.goal = value;
      } else {
        data.extraAnswers.push({ label: key, value });
      }
    }
  }

  return {
    data,
    filenameEntityId: lead.id,
  };
}
