import { generateSecureId } from "@/lib/id";
import type {
  CompanySettings,
  Invoice,
  InvoiceDisplayStatus,
  InvoiceListRow,
} from "@/lib/invoices/types";

export class InvoiceApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: string[];

  constructor(status: number, code: string, message: string, fields?: string[]) {
    super(message);
    this.name = "InvoiceApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const body = (payload ?? {}) as { error?: string; message?: string; fields?: string[] };
    throw new InvoiceApiError(
      res.status,
      body.error ?? "error",
      body.message ?? "Не удалось выполнить операцию",
      body.fields
    );
  }
  return payload as T;
}

export type ListResponse = { rows: InvoiceListRow[]; total: number };

export const invoiceApi = {
  list(params: { q?: string; status?: string; orderId?: string; offset?: number; limit?: number }) {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    if (params.status) search.set("status", params.status);
    if (params.orderId) search.set("orderId", params.orderId);
    if (params.offset) search.set("offset", String(params.offset));
    if (params.limit) search.set("limit", String(params.limit));
    return request<ListResponse>(`/api/invoices?${search.toString()}`);
  },
  get(id: string) {
    return request<{ invoice: Invoice; events: Array<{ type: string; meta: string; createdAt: string }> }>(
      `/api/invoices/${id}`
    );
  },
  create(body: unknown) {
    return request<{ invoice: Invoice }>("/api/invoices", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  update(id: string, body: unknown) {
    return request<{ invoice: Invoice }>(`/api/invoices/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },
  remove(id: string) {
    return request<{ ok: true }>(`/api/invoices/${id}`, { method: "DELETE" });
  },
  issue(id: string) {
    return request<{ invoice: Invoice; alreadyIssued: boolean; pdfOk: boolean }>(
      `/api/invoices/${id}/issue`,
      { method: "POST" }
    );
  },
  cancel(id: string, reason: string) {
    return request<{ invoice: Invoice }>(`/api/invoices/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },
  duplicate(id: string) {
    return request<{ invoice: Invoice }>(`/api/invoices/${id}/duplicate`, { method: "POST" });
  },
  addPayment(id: string, body: unknown, idempotencyKey?: string) {
    const key = idempotencyKey || generateSecureId("pay-");
    return request<{ invoice: Invoice; replayed?: boolean }>(
      `/api/invoices/${id}/payments`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      }
    );
  },
  fromOrder(orderId: string, locale: "ru" | "kk" = "ru") {
    return request<{ invoices: Invoice[] }>("/api/invoices/from-order", {
      method: "POST",
      body: JSON.stringify({ orderId, locale }),
    });
  },
  counts(orderIds: string[]) {
    return request<{ counts: Record<string, number> }>(
      `/api/invoices/counts?orderIds=${encodeURIComponent(orderIds.join(","))}`
    );
  },
  getCompany() {
    return request<{ settings: CompanySettings; missing: string[] }>("/api/settings/company");
  },
  saveCompany(body: unknown) {
    return request<{ settings: CompanySettings; missing: string[] }>("/api/settings/company", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },
  async pdfBlob(id: string): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(`/api/invoices/${id}/pdf`, { cache: "no-store" });
    if (!res.ok) {
      let message = "Не удалось получить PDF";
      let code = "error";
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        message = body.message ?? message;
        code = body.error ?? code;
      } catch {
        // not JSON
      }
      throw new InvoiceApiError(res.status, code, message);
    }
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const match = /filename="([^"]+)"/.exec(disposition);
    return { blob: await res.blob(), filename: match?.[1] ?? "Turan_Invoice.pdf" };
  },
};

export const STATUS_LABELS: Record<InvoiceDisplayStatus, string> = {
  draft: "Черновик",
  issued: "Выставлен",
  partially_paid: "Частично оплачен",
  paid: "Оплачен",
  cancelled: "Аннулирован",
  overdue: "Просрочен",
};

export const STATUS_BADGE_CLASS: Record<InvoiceDisplayStatus, string> = {
  draft: "border-line bg-ivory text-muted",
  issued: "border-navy/30 bg-white text-navy",
  partially_paid: "border-amber-300 bg-amber-50 text-amber-900",
  paid: "border-emerald-300 bg-emerald-50 text-emerald-900",
  cancelled: "border-line bg-ivory text-muted line-through",
  overdue: "border-red-300 bg-red-50 text-red-800",
};

export const PAYMENT_METHOD_LABELS = {
  bank_transfer: "Банковский перевод",
  cash: "Наличные",
  card: "Карта",
  other: "Другое",
} as const;

export const COMPANY_FIELD_LABELS: Record<string, string> = {
  legalName: "Наименование",
  bin: "БИН/ИИН",
  legalAddress: "Юридический адрес",
  bankName: "Банк",
  bik: "БИК",
  iban: "ИИК (IBAN)",
  kbe: "Кбе",
  vatRateBp: "Ставка НДС",
};

export function formatCalendarDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${d}.${m}.${y}` : iso;
}
