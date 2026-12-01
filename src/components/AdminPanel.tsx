"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { PdfButton } from "@/components/documents/PdfButton";
import { invoiceApi, InvoiceApiError } from "@/components/invoices/api";
import { CompanySettingsPanel } from "@/components/invoices/CompanySettingsPanel";
import type { InvoicePrefill } from "@/components/invoices/InvoiceEditor";
import { InvoicesTab, type InvoicesIntent } from "@/components/invoices/InvoicesTab";
import { IntegrationsTab } from "@/components/IntegrationsTab";
import { SystemHealthTab } from "@/components/SystemHealthTab";
import {
  PdfDialog,
  type PdfDialogSource,
} from "@/components/documents/PdfDialog";
import {
  MAX_QUOTE_ITEMS,
  MAX_SUMMARY_ORDERS,
} from "@/core/pdf/limits";
import type { PdfTemplateId } from "@/core/pdf/types";
import type { ClientWithStats } from "@/lib/clients";
import {
  createInitialResourceState,
  formatErrorWithRequestId,
  parseApiErrorResponse,
  parseNetworkError,
  reduceResourceError,
  reduceResourceSuccess,
  type ResourceState,
} from "@/lib/api/client";
import {
  CURRENCIES,
  DisplayCurrency,
  currencySymbol,
  normalizeCurrencyCode,
} from "@/lib/currency";
import { legacyCurrencyToInvoiceCurrency, majorToMinor } from "@/lib/invoices/money";
import type { Lead, LeadStatus } from "@/lib/leads";
import type { Order, OrderStatus } from "@/lib/orders";
import { toWhatsAppPhone } from "@/lib/phone";
import { formatPrice, Product } from "@/lib/product-utils";

const emptyForm = {
  title: "",
  description: "",
  price: "",
  currency: "KZT" as DisplayCurrency,
  type: "service" as "product" | "service",
  image: "",
  cover: "",
  format: "",
  duration: "",
  includes: "",
  active: true,
};

type Tab =
  | "orders"
  | "leads"
  | "clients"
  | "products"
  | "invoices"
  | "integrations"
  | "system"
  | "settings";

const STATUS_LABELS: Record<OrderStatus, string> = {
  new: "Новый",
  processing: "В работе",
  done: "Готов",
  cancelled: "Отменён",
};

const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: "Новая",
  contacted: "В работе",
  done: "Закрыта",
};

function formatDate(value: string) {
  try {
    return new Date(value).toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return value;
  }
}

function buildOrderWhatsAppUrl(order: Order) {
  const phone = toWhatsAppPhone(order.customerPhone);
  if (!phone) return null;

  const lines = order.items.map(
    (item, index) =>
      `${index + 1}. ${item.title} × ${item.qty} — ${formatPrice(
        item.price * item.qty,
        item.currency
      )}`
  );

  const text = [
    `Здравствуйте, ${order.customerName}!`,
    "",
    "Пишем по вашему заказу с сайта:",
    ...lines,
    "",
    `Итого: ${formatPrice(order.total, order.currency)}`,
    "",
    "Готовы ответить на вопросы и подтвердить заказ.",
  ].join("\n");

  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function buildLeadWhatsAppUrl(lead: Lead) {
  const phone = toWhatsAppPhone(lead.phone);
  if (!phone) return null;
  const text = `Здравствуйте, ${lead.name}! Пишем по вашей заявке с сайта Turan Law Partners.`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function buildClientWhatsAppUrl(client: ClientWithStats) {
  const phone = toWhatsAppPhone(client.phone);
  if (!phone) return null;
  const text = `Здравствуйте, ${client.name}!`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function deliveryLabel(delivery: Lead["delivery"]) {
  if (delivery === "delivered" || delivery === "bitrix") {
    return "Доставлено в Bitrix24";
  }
  if (delivery === "pending") return "В очереди Bitrix24";
  if (delivery === "processing") return "Отправляется в Bitrix24…";
  if (delivery === "retry_scheduled") return "Ожидает повтора Bitrix24";
  if (delivery === "configuration_required") {
    return "Bitrix24 не настроен (сохранено локально)";
  }
  if (delivery === "delivery_unknown") {
    return "Bitrix24: требуется сверка";
  }
  if (delivery === "failed" || delivery === "bitrix_failed") {
    return "Ошибка доставки в Bitrix24 · сохранено локально";
  }
  return "Сохранено локально (без отправки в Bitrix24)";
}

function ResourceErrorView({
  state,
  onRetry,
}: {
  state: ResourceState<unknown>;
  onRetry: () => void;
}) {
  if (!state.error) return null;
  const text = formatErrorWithRequestId({
    message: state.error.message,
    requestId: state.error.requestId,
  });

  if (state.status === "stale") {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
      >
        <span>
          Показаны ранее загруженные данные (актуальность не подтверждена): {text}
        </span>
        <button
          type="button"
          onClick={onRetry}
          className="border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-navy hover:border-navy"
        >
          Повторить
        </button>
      </div>
    );
  }

  if (state.status === "error" || state.status === "forbidden") {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-800"
      >
        <span>{text}</span>
        {state.status === "error" && (
          <button
            type="button"
            onClick={onRetry}
            className="border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-900 hover:bg-red-100"
          >
            Повторить
          </button>
        )}
      </div>
    );
  }

  return null;
}

export function AdminPanel({ initiallyAuthed }: { initiallyAuthed: boolean }) {
  const [authed, setAuthed] = useState(initiallyAuthed);
  const [password, setPassword] = useState("");
  const [tab, setTab] = useState<Tab>("orders");
  const [productsState, setProductsState] = useState<ResourceState<Product[]>>(
    () => createInitialResourceState<Product[]>([])
  );
  const [ordersState, setOrdersState] = useState<ResourceState<Order[]>>(() =>
    createInitialResourceState<Order[]>([])
  );
  const [leadsState, setLeadsState] = useState<ResourceState<Lead[]>>(() =>
    createInitialResourceState<Lead[]>([])
  );
  const [clientsState, setClientsState] = useState<
    ResourceState<ClientWithStats[]>
  >(() => createInitialResourceState<ClientWithStats[]>([]));
  const products = productsState.data;
  const orders = ordersState.data;
  const leads = leadsState.data;
  const clients = clientsState.data;

  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | undefined>(
    undefined
  );
  const [error, setError] = useState("");
  const [conflictBanner, setConflictBanner] = useState("");
  const conflictTimerRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [pdfModal, setPdfModal] = useState<{
    templateId: PdfTemplateId;
    source: PdfDialogSource;
    initialCustomerName?: string;
  } | null>(null);
  const [invoicesIntent, setInvoicesIntent] = useState<InvoicesIntent | null>(null);
  const [invoiceCounts, setInvoiceCounts] = useState<Record<string, number>>({});
  const [invoiceCancelledCounts, setInvoiceCancelledCounts] = useState<
    Record<string, number>
  >({});
  const [invoiceCountsError, setInvoiceCountsError] = useState("");
  const [invoiceCountsReloadKey, setInvoiceCountsReloadKey] = useState(0);
  const [invoiceBusyOrder, setInvoiceBusyOrder] = useState<string | null>(null);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedProductQtys, setSelectedProductQtys] = useState<
    Record<string, number>
  >({});
  const inFlightTabRef = useRef<Record<Tab, boolean>>({
    orders: false,
    leads: false,
    clients: false,
    products: false,
    invoices: false,
    integrations: false,
    system: false,
    settings: false,
  });

  const clearConflictBanner = useCallback(() => {
    if (conflictTimerRef.current !== null) {
      window.clearTimeout(conflictTimerRef.current);
      conflictTimerRef.current = null;
    }
    setConflictBanner("");
  }, []);

  const notifyConflict = useCallback((msg: string) => {
    if (conflictTimerRef.current !== null) {
      window.clearTimeout(conflictTimerRef.current);
      conflictTimerRef.current = null;
    }
    setConflictBanner(msg);
    conflictTimerRef.current = window.setTimeout(() => {
      conflictTimerRef.current = null;
      setConflictBanner("");
    }, 8_000);
  }, []);

  useEffect(() => {
    return () => {
      if (conflictTimerRef.current !== null) {
        window.clearTimeout(conflictTimerRef.current);
        conflictTimerRef.current = null;
      }
    };
  }, []);

  const loadProducts = useCallback(async () => {
    setProductsState((prev) =>
      prev.loadedOnce ? prev : { ...prev, status: "loading" }
    );
    try {
      const res = await fetch("/api/products?all=1", { cache: "no-store" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setProductsState((prev) => reduceResourceError(prev, parsed));
        return;
      }
      const data = (await res.json()) as Product[];
      setProductsState(reduceResourceSuccess(data, data.length === 0));
    } catch (err) {
      const parsed = parseNetworkError(err, "ru");
      setProductsState((prev) => reduceResourceError(prev, parsed));
    }
  }, []);

  const loadOrders = useCallback(async () => {
    setOrdersState((prev) =>
      prev.loadedOnce ? prev : { ...prev, status: "loading" }
    );
    try {
      const res = await fetch("/api/orders", { cache: "no-store" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setOrdersState((prev) => reduceResourceError(prev, parsed));
        return;
      }
      const data = (await res.json()) as Order[];
      setOrdersState(reduceResourceSuccess(data, data.length === 0));
    } catch (err) {
      const parsed = parseNetworkError(err, "ru");
      setOrdersState((prev) => reduceResourceError(prev, parsed));
    }
  }, []);

  const loadLeads = useCallback(async () => {
    setLeadsState((prev) =>
      prev.loadedOnce ? prev : { ...prev, status: "loading" }
    );
    try {
      const res = await fetch("/api/leads", { cache: "no-store" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setLeadsState((prev) => reduceResourceError(prev, parsed));
        return;
      }
      const data = (await res.json()) as Lead[];
      setLeadsState(reduceResourceSuccess(data, data.length === 0));
    } catch (err) {
      const parsed = parseNetworkError(err, "ru");
      setLeadsState((prev) => reduceResourceError(prev, parsed));
    }
  }, []);

  const loadClients = useCallback(async () => {
    setClientsState((prev) =>
      prev.loadedOnce ? prev : { ...prev, status: "loading" }
    );
    try {
      const res = await fetch("/api/clients", { cache: "no-store" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setClientsState((prev) => reduceResourceError(prev, parsed));
        return;
      }
      const data = (await res.json()) as ClientWithStats[];
      setClientsState(reduceResourceSuccess(data, data.length === 0));
    } catch (err) {
      const parsed = parseNetworkError(err, "ru");
      setClientsState((prev) => reduceResourceError(prev, parsed));
    }
  }, []);

  const refreshActiveTab = useCallback(async () => {
    const targetTab = tab;
    if (inFlightTabRef.current[targetTab]) return;
    inFlightTabRef.current[targetTab] = true;
    try {
      if (targetTab === "products" || targetTab === "invoices") await loadProducts();
      if (targetTab === "orders") await loadOrders();
      if (targetTab === "leads") await loadLeads();
      if (targetTab === "clients") await loadClients();
    } finally {
      inFlightTabRef.current[targetTab] = false;
    }
  }, [tab, loadProducts, loadOrders, loadLeads, loadClients]);

  useEffect(() => {
    if (!authed) return;
    void refreshActiveTab();
  }, [authed, refreshActiveTab]);

  // Keep multiple admins / open tabs in sync automatically
  useEffect(() => {
    if (!authed) return;

    function onVisibility() {
      if (document.visibilityState === "visible") {
        void refreshActiveTab();
      }
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      // Don't interrupt active product editing form state, only refresh list
      void refreshActiveTab();
    }, 25_000);

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [authed, refreshActiveTab]);

  // Invoice counts per order: preserve previous counts on transient errors (partial failure),
  // silently ignore only when the invoice module is not yet migrated.
  useEffect(() => {
    if (!authed || tab !== "orders" || orders.length === 0) return;
    let cancelled = false;
    invoiceApi
      .counts(orders.map((o) => o.id))
      .then((res) => {
        if (cancelled) return;
        setInvoiceCounts(res.counts);
        setInvoiceCancelledCounts(res.cancelledCounts ?? {});
        setInvoiceCountsError("");
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof InvoiceApiError) {
          if (err.status === 401) {
            setAuthed(false);
            return;
          }
          if (err.status === 503 && err.code === "module_not_migrated") {
            setInvoiceCountsError("");
            return;
          }
          setInvoiceCountsError(err.message);
          return;
        }
        setInvoiceCountsError("Не удалось обновить счётчики связанных счетов.");
      });
    return () => {
      cancelled = true;
    };
  }, [authed, tab, orders, invoiceCountsReloadKey]);

  const clearInvoicesIntent = useCallback(() => setInvoicesIntent(null), []);
  const handleUnauthorized = useCallback(() => setAuthed(false), []);

  async function createInvoiceFromOrder(order: Order) {
    setInvoiceBusyOrder(order.id);
    try {
      const { invoices } = await invoiceApi.fromOrder(order.id);
      setTab("invoices");
      if (invoices.length === 1) {
        setInvoicesIntent({ kind: "edit", id: invoices[0].id });
      } else {
        setInvoicesIntent({ kind: "order", orderId: order.id });
        notifyConflict(
          `Заказ содержит позиции в разных валютах — создано черновиков: ${invoices.length} (по одному на валюту).`
        );
      }
    } catch (err) {
      if (err instanceof InvoiceApiError) {
        if (err.status === 401) {
          setAuthed(false);
          return;
        }
        if (err.status === 503 && err.code === "module_not_migrated") {
          setTab("invoices");
          return;
        }
        notifyConflict(err.message);
        return;
      }
      notifyConflict("Не удалось создать счёт из заказа");
    } finally {
      setInvoiceBusyOrder(null);
    }
  }

  function createInvoiceFromProducts(ids: string[]) {
    const chosen = products.filter((p) => ids.includes(p.id));
    const currencies = new Set(chosen.map((p) => legacyCurrencyToInvoiceCurrency(p.currency)));
    if (currencies.size !== 1 || currencies.has(null)) {
      notifyConflict(
        "Для одного счёта выберите услуги в одной валюте (KZT, USD или RUB). Конвертация не выполняется."
      );
      return;
    }
    const currency = [...currencies][0]!;
    const prefill: InvoicePrefill = {
      currency,
      items: chosen.map((p) => ({
        productId: p.id,
        name: p.title,
        unit: p.type === "product" ? "шт." : "услуга",
        qty: selectedProductQtys[p.id] || 1,
        priceMinor: majorToMinor(p.price),
      })),
    };
    setTab("invoices");
    setInvoicesIntent({ kind: "new", prefill });
  }

  async function login(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        if (res.status === 429) {
          setError(
            parsed.retryAfterSec
              ? `Слишком много попыток входа. Повторите через ${parsed.retryAfterSec} сек.`
              : parsed.message
          );
          return;
        }
        if (res.status === 503) {
          setError(
            formatErrorWithRequestId({
              message: parsed.message,
              requestId: parsed.requestId,
            })
          );
          return;
        }
        setError(
          res.status === 401
            ? "Неверный пароль"
            : formatErrorWithRequestId({
                message: parsed.message,
                requestId: parsed.requestId,
              })
        );
        return;
      }
      setAuthed(true);
      setPassword("");
    } catch (err) {
      setError(parseNetworkError(err, "ru").message);
    } finally {
      setLoading(false);
    }
  }

  function resetClientSessionState() {
    clearConflictBanner();
    setAuthed(false);
    setPdfModal(null);
    setSelectedOrderIds([]);
    setSelectedProductQtys({});
    setProductsState(createInitialResourceState<Product[]>([]));
    setOrdersState(createInitialResourceState<Order[]>([]));
    setLeadsState(createInitialResourceState<Lead[]>([]));
    setClientsState(createInitialResourceState<ClientWithStats[]>([]));
    setInvoiceCounts({});
    setInvoiceCancelledCounts({});
    setInvoiceCountsError("");
  }

  async function logout() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/login", { method: "DELETE" });
      if (res.ok || res.status === 401) {
        resetClientSessionState();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message: parsed.message || "Не удалось завершить сессию на сервере.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    } finally {
      setLoading(false);
    }
  }

  async function logoutAllDevices() {
    if (!confirm("Завершить все активные сессии администратора на всех устройствах?")) {
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/admin/sessions/revoke-all", {
        method: "POST",
      });
      if (res.ok || res.status === 401) {
        resetClientSessionState();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message: parsed.message || "Не удалось отозвать сессии на сервере.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    } finally {
      setLoading(false);
    }
  }

  function toggleOrderSelection(orderId: string) {
    setSelectedOrderIds((prev) => {
      if (prev.includes(orderId)) return prev.filter((id) => id !== orderId);
      if (prev.length >= MAX_SUMMARY_ORDERS) return prev;
      return [...prev, orderId];
    });
  }

  function toggleProductSelection(productId: string) {
    setSelectedProductQtys((prev) => {
      if (prev[productId]) {
        const next = { ...prev };
        delete next[productId];
        return next;
      }
      if (Object.keys(prev).length >= MAX_QUOTE_ITEMS) return prev;
      return { ...prev, [productId]: 1 };
    });
  }

  function setSelectedProductQty(productId: string, raw: number) {
    const qty = Math.max(1, Math.min(99, Math.floor(raw) || 1));
    setSelectedProductQtys((prev) =>
      prev[productId] ? { ...prev, [productId]: qty } : prev
    );
  }

  function startEdit(product: Product) {
    setEditingId(product.id);
    setEditingUpdatedAt(product.updatedAt);
    setForm({
      title: product.title,
      description: product.description,
      price: String(product.price),
      currency: normalizeCurrencyCode(product.currency),
      type: product.type === "product" ? "product" : "service",
      image: product.image,
      cover: product.cover || "",
      format: product.format || "",
      duration: product.duration || "",
      includes: (product.includes || []).join("\n"),
      active: product.active,
    });
  }

  function resetForm() {
    setEditingId(null);
    setEditingUpdatedAt(undefined);
    setForm(emptyForm);
  }

  async function saveProduct(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    const payload = {
      title: form.title.trim(),
      description: form.description.trim(),
      price: Number(form.price),
      currency: currencySymbol(form.currency),
      type: form.type,
      image: form.image.trim(),
      cover: form.cover.trim(),
      format: form.format.trim(),
      duration: form.duration.trim(),
      includes: form.includes,
      active: form.active,
      ...(editingId && editingUpdatedAt ? { ifUpdatedAt: editingUpdatedAt } : {}),
    };

    try {
      const res = await fetch(
        editingId ? `/api/products/${editingId}` : "/api/products",
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.status === 409) {
        await loadProducts();
        notifyConflict(
          "Товар был изменён другим сотрудником. Список обновлён — проверьте изменения, ваши введённые поля сохранены в форме."
        );
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setError(
          formatErrorWithRequestId({
            message: parsed.message,
            requestId: parsed.requestId,
          })
        );
        return;
      }
      resetForm();
      await loadProducts();
    } catch (err) {
      setError(parseNetworkError(err, "ru").message);
    } finally {
      setLoading(false);
    }
  }

  async function removeProduct(id: string) {
    if (!confirm("Удалить товар?")) return;
    try {
      const res = await fetch(`/api/products/${id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok || res.status === 404) {
        await loadProducts();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message: parsed.message || "Не удалось удалить товар.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  async function changeOrderStatus(order: Order, status: OrderStatus) {
    try {
      const res = await fetch(`/api/orders/${order.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ifUpdatedAt: order.updatedAt }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.status === 409) {
        notifyConflict(
          "Статус этого заказа только что изменил другой сотрудник — список обновлён."
        );
      } else if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        notifyConflict(
          formatErrorWithRequestId({
            message: parsed.message || "Не удалось обновить статус заказа.",
            requestId: parsed.requestId,
          })
        );
      }
      await loadOrders();
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  async function removeOrder(id: string) {
    if (!confirm("Удалить заказ?")) return;
    try {
      const res = await fetch(`/api/orders/${id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok || res.status === 404) {
        await loadOrders();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message:
            res.status === 409
              ? parsed.message ||
                "По заказу есть связанные счета (в том числе аннулированные). Переведите заказ в статус «Отменён»."
              : parsed.message || "Не удалось удалить заказ.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  async function changeLeadStatus(lead: Lead, status: LeadStatus) {
    try {
      const res = await fetch(`/api/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ifUpdatedAt: lead.updatedAt }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.status === 409) {
        notifyConflict(
          "Статус заявки только что изменил другой сотрудник — список обновлён."
        );
      } else if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        notifyConflict(
          formatErrorWithRequestId({
            message: parsed.message || "Не удалось обновить статус заявки.",
            requestId: parsed.requestId,
          })
        );
      }
      await loadLeads();
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  async function removeLead(id: string) {
    if (!confirm("Удалить заявку?")) return;
    try {
      const res = await fetch(`/api/leads/${id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok || res.status === 404) {
        await loadLeads();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message: parsed.message || "Не удалось удалить заявку.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  async function removeClient(id: string) {
    if (!confirm("Удалить клиента из базы?")) return;
    try {
      const res = await fetch(`/api/clients/${id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok || res.status === 404) {
        await loadClients();
        return;
      }
      const parsed = await parseApiErrorResponse(res, "ru");
      notifyConflict(
        formatErrorWithRequestId({
          message: parsed.message || "Не удалось удалить клиента.",
          requestId: parsed.requestId,
        })
      );
    } catch (err) {
      notifyConflict(parseNetworkError(err, "ru").message);
    }
  }

  if (!authed) {
    return (
      <form
        onSubmit={login}
        className="mx-auto max-w-md border border-line bg-white p-8"
      >
        <h1 className="font-display text-3xl text-navy">Админка</h1>
        <p className="mt-2 text-sm text-muted">Введите пароль для входа</p>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-6 w-full border border-line px-4 py-3 outline-none focus:border-gold"
          placeholder="Пароль"
          required
        />
        {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
        <button
          type="submit"
          disabled={loading}
          className="mt-5 w-full bg-navy px-4 py-3 text-sm text-white disabled:opacity-50"
        >
          Войти
        </button>
      </form>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-4xl text-navy">CRM / Админка</h1>
          <p className="mt-2 text-sm text-muted">
            Заказы, заявки с анкеты/форм, клиенты и каталог услуг
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={logoutAllDevices}
            disabled={loading}
            className="border border-red-200 px-4 py-2 text-sm text-red-700 hover:border-red-400 hover:bg-red-50 disabled:opacity-50"
          >
            Выйти на всех устройствах
          </button>
          <button
            type="button"
            onClick={logout}
            disabled={loading}
            className="border border-line px-4 py-2 text-sm text-muted hover:border-navy hover:text-navy disabled:opacity-50"
          >
            Выйти
          </button>
        </div>
      </div>

      {conflictBanner && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <span>{conflictBanner}</span>
          <button
            type="button"
            onClick={clearConflictBanner}
            className="text-xs underline underline-offset-4 hover:text-navy"
          >
            Закрыть
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        {(
          [
            ["orders", `Заказы${tab === "orders" ? ` (${orders.length})` : ""}`],
            ["leads", `Заявки${tab === "leads" ? ` (${leads.length})` : ""}`],
            [
              "clients",
              `Клиенты${tab === "clients" ? ` (${clients.length})` : ""}`,
            ],
            ["products", "Товары"],
            ["invoices", "Счета"],
            ["integrations", "Интеграции"],
            ["system", "Состояние системы"],
            ["settings", "Настройки"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-4 py-2 text-sm transition ${
              tab === id
                ? "bg-navy text-white"
                : "border border-line text-navy hover:border-gold"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "orders" && (() => {
        const visibleSelectedOrders = selectedOrderIds.filter((id) =>
          orders.some((o) => o.id === id)
        );
        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl text-navy">Заказы</h2>
              <p className="mt-1 text-sm text-muted">
                Сохраняются автоматически при оформлении на сайте и в AI-чате
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {orders.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedOrderIds(
                        visibleSelectedOrders.length > 0
                          ? []
                          : orders.slice(0, MAX_SUMMARY_ORDERS).map((o) => o.id)
                      )
                    }
                    className="border border-line px-3 py-2 text-sm text-navy hover:border-gold"
                  >
                    {visibleSelectedOrders.length > 0
                      ? `Снять выбор (${visibleSelectedOrders.length})`
                      : `Выбрать все (до ${MAX_SUMMARY_ORDERS})`}
                  </button>
                  {visibleSelectedOrders.length >= MAX_SUMMARY_ORDERS && (
                    <span className="text-xs text-amber-800">
                      Лимит сводки: {MAX_SUMMARY_ORDERS} заказов
                    </span>
                  )}
                  <PdfButton
                    variant="primary"
                    label={
                      visibleSelectedOrders.length > 0
                        ? `Сводка PDF (${visibleSelectedOrders.length})`
                        : "Сводка PDF"
                    }
                    disabled={visibleSelectedOrders.length === 0}
                    onClick={() =>
                      setPdfModal({
                        templateId: "orders_summary",
                        source: {
                          type: "orders",
                          ids: visibleSelectedOrders,
                        },
                      })
                    }
                  />
                </>
              )}
              <button
                type="button"
                onClick={() => void loadOrders()}
                className="border border-line px-4 py-2 text-sm hover:border-gold"
              >
                Обновить
              </button>
            </div>
          </div>

          <ResourceErrorView
            state={ordersState}
            onRetry={() => void loadOrders()}
          />

          {invoiceCountsError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
            >
              <span>
                Частичный сбой: не удалось обновить счётчики связанных счетов (
                {invoiceCountsError}). Предыдущие значения сохранены.
              </span>
              <button
                type="button"
                onClick={() => setInvoiceCountsReloadKey((k) => k + 1)}
                className="border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-navy hover:border-navy"
              >
                Повторить
              </button>
            </div>
          )}

          {ordersState.status === "loading" && !ordersState.loadedOnce ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Загрузка заказов…
            </p>
          ) : ordersState.status === "empty" ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Пока нет заказов
            </p>
          ) : orders.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {orders.map((order) => {
                const whatsappUrl = buildOrderWhatsAppUrl(order);
                const isSelected = visibleSelectedOrders.includes(order.id);
                return (
                  <article
                    key={order.id}
                    className={`flex flex-col border bg-white p-5 transition ${
                      isSelected ? "border-gold ring-1 ring-gold/40" : "border-line"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={
                            !isSelected &&
                            visibleSelectedOrders.length >= MAX_SUMMARY_ORDERS
                          }
                          onChange={() => toggleOrderSelection(order.id)}
                          aria-label={`Выбрать заказ ${order.id} для сводки PDF`}
                          title={
                            !isSelected &&
                            visibleSelectedOrders.length >= MAX_SUMMARY_ORDERS
                              ? `В сводке не более ${MAX_SUMMARY_ORDERS} заказов`
                              : undefined
                          }
                          className="mt-1.5 shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                        />
                        <div className="min-w-0">
                          <p className="font-display text-xl text-navy">
                            {order.customerName}
                          </p>
                          <p className="mt-1 text-sm text-navy">
                            <a
                              href={`tel:${order.customerPhone.replace(/\s/g, "")}`}
                              className="hover:text-gold-dim"
                            >
                              {order.customerPhone}
                            </a>
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] uppercase tracking-wide text-muted">
                        {STATUS_LABELS[order.status]}
                      </span>
                    </div>

                    <p className="mt-2 text-xs text-muted">
                      {formatDate(order.createdAt)} ·{" "}
                      {order.channel === "telegram" ? "Telegram" : "WhatsApp"}
                    </p>

                    <ul className="mt-4 flex-1 space-y-2 border-t border-line pt-4">
                      {order.items.map((item, index) => (
                        <li
                          key={`${order.id}-${item.productId}-${index}`}
                          className="flex items-start justify-between gap-3 text-sm"
                        >
                          <span className="text-navy">
                            {item.title}{" "}
                            <span className="text-muted">× {item.qty}</span>
                          </span>
                          <span className="shrink-0 text-muted">
                            {formatPrice(item.price * item.qty, item.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
                      <span className="text-sm text-muted">Итого</span>
                      <span className="font-display text-2xl text-navy">
                        {formatPrice(order.total, order.currency)}
                      </span>
                    </div>

                    <div className="mt-4 flex flex-col gap-2">
                      {whatsappUrl && (
                        <a
                          href={whatsappUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="bg-[#25D366] px-3 py-2 text-center text-sm text-white transition hover:opacity-90"
                        >
                          WhatsApp
                        </a>
                      )}
                      <PdfButton
                        label="Бланк PDF"
                        onClick={() =>
                          setPdfModal({
                            templateId: "order",
                            source: { type: "order", id: order.id },
                          })
                        }
                      />
                      <button
                        type="button"
                        disabled={
                          invoiceBusyOrder === order.id ||
                          order.status === "cancelled"
                        }
                        onClick={() => void createInvoiceFromOrder(order)}
                        title={
                          order.status === "cancelled"
                            ? "Для отменённого заказа счёт не выставляется"
                            : undefined
                        }
                        className="border border-navy/25 bg-white px-3 py-2 text-sm text-navy transition hover:border-gold hover:text-gold-dim disabled:opacity-45"
                      >
                        {invoiceBusyOrder === order.id
                          ? "Создание…"
                          : "Выставить счёт"}
                      </button>
                      {(invoiceCounts[order.id] ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setTab("invoices");
                            setInvoicesIntent({
                              kind: "order",
                              orderId: order.id,
                            });
                          }}
                          className="text-left text-xs text-gold-dim underline underline-offset-4 hover:text-navy"
                        >
                          Счета по заказу: {invoiceCounts[order.id]}
                          {(invoiceCancelledCounts[order.id] ?? 0) > 0
                            ? ` (аннулир.: ${invoiceCancelledCounts[order.id]})`
                            : ""}
                        </button>
                      )}
                      <select
                        value={order.status}
                        onChange={(e) =>
                          void changeOrderStatus(
                            order,
                            e.target.value as OrderStatus
                          )
                        }
                        className="border border-line bg-white px-3 py-2 text-sm outline-none focus:border-gold"
                      >
                        {(Object.keys(STATUS_LABELS) as OrderStatus[]).map(
                          (status) => (
                            <option key={status} value={status}>
                              {STATUS_LABELS[status]}
                            </option>
                          )
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => void removeOrder(order.id)}
                        title={
                          (invoiceCounts[order.id] ?? 0) > 0
                            ? "По заказу есть связанные счета (включая аннулированные): удаление заблокировано сервером — переведите заказ в статус «Отменён»."
                            : undefined
                        }
                        className="border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50"
                      >
                        {(invoiceCounts[order.id] ?? 0) > 0
                          ? "Удалить (есть счета)"
                          : "Удалить"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </div>
        );
      })()}

      {tab === "leads" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl text-navy">Заявки</h2>
              <p className="mt-1 text-sm text-muted">
                Все обращения из анкеты, страницы контактов и AI-чата (с резервным локальным хранением)
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadLeads()}
              className="border border-line px-4 py-2 text-sm hover:border-gold"
            >
              Обновить
            </button>
          </div>

          <ResourceErrorView
            state={leadsState}
            onRetry={() => void loadLeads()}
          />

          {leadsState.status === "loading" && !leadsState.loadedOnce ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Загрузка заявок…
            </p>
          ) : leadsState.status === "empty" ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Пока нет заявок
            </p>
          ) : leads.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {leads.map((lead) => {
                const whatsappUrl = buildLeadWhatsAppUrl(lead);
                const answersEntries = lead.answers
                  ? Object.entries(lead.answers)
                  : [];
                return (
                  <article
                    key={lead.id}
                    className="flex flex-col border border-line bg-white p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-display text-xl text-navy">
                          {lead.name}
                        </p>
                        <p className="mt-1 text-sm text-navy">
                          <a
                            href={`tel:${lead.phone.replace(/\s/g, "")}`}
                            className="hover:text-gold-dim"
                          >
                            {lead.phone}
                          </a>
                        </p>
                      </div>
                      <span className="text-[11px] uppercase tracking-wide text-muted">
                        {LEAD_STATUS_LABELS[lead.status]}
                      </span>
                    </div>

                    <p className="mt-2 text-xs text-muted">
                      {formatDate(lead.createdAt)} · {lead.source} ·{" "}
                      <span
                        className={
                          lead.delivery === "delivered" ||
                          lead.delivery === "bitrix"
                            ? "text-emerald-800"
                            : lead.delivery === "failed" ||
                                lead.delivery === "bitrix_failed" ||
                                lead.delivery === "configuration_required" ||
                                lead.delivery === "delivery_unknown"
                              ? "text-amber-800"
                              : "text-muted"
                        }
                      >
                        {deliveryLabel(lead.delivery)}
                        {lead.externalId ? ` (#${lead.externalId})` : ""}
                      </span>
                    </p>
                    {lead.delivery !== "delivered" &&
                      lead.delivery !== "bitrix" &&
                      lead.deliveryError && (
                        <p className="mt-1 text-[11px] text-amber-800/90">
                          {lead.deliveryError}
                        </p>
                      )}

                    {(lead.message || answersEntries.length > 0) && (
                      <div className="mt-4 flex-1 space-y-2 border-t border-line pt-4 text-sm">
                        {lead.message && (
                          <p className="whitespace-pre-line text-navy">
                            {lead.message}
                          </p>
                        )}
                        {answersEntries.length > 0 && (
                          <ul className="space-y-1 text-xs text-muted">
                            {answersEntries.map(([k, v]) => (
                              <li key={k}>
                                <span className="text-navy">{k}:</span> {v}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
                      {whatsappUrl && (
                        <a
                          href={whatsappUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="bg-[#25D366] px-3 py-2 text-center text-sm text-white transition hover:opacity-90"
                        >
                          WhatsApp
                        </a>
                      )}
                      <PdfButton
                        label="Анкета PDF"
                        onClick={() =>
                          setPdfModal({
                            templateId: "lead_brief",
                            source: { type: "lead", id: lead.id },
                          })
                        }
                      />
                      <select
                        value={lead.status}
                        onChange={(e) =>
                          void changeLeadStatus(
                            lead,
                            e.target.value as LeadStatus
                          )
                        }
                        className="border border-line bg-white px-3 py-2 text-sm outline-none focus:border-gold"
                      >
                        {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map(
                          (st) => (
                            <option key={st} value={st}>
                              {LEAD_STATUS_LABELS[st]}
                            </option>
                          )
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => void removeLead(lead.id)}
                        className="border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50"
                      >
                        Удалить
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {tab === "clients" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl text-navy">Клиенты</h2>
              <p className="mt-1 text-sm text-muted">
                Без дублей по телефону. Удаление скрывает клиента до нового обращения.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadClients()}
              className="border border-line px-4 py-2 text-sm hover:border-gold"
            >
              Обновить
            </button>
          </div>

          <ResourceErrorView
            state={clientsState}
            onRetry={() => void loadClients()}
          />

          {clientsState.status === "loading" && !clientsState.loadedOnce ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Загрузка клиентов…
            </p>
          ) : clientsState.status === "empty" ? (
            <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
              Пока нет клиентов
            </p>
          ) : clients.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {clients.map((client) => {
                const whatsappUrl = buildClientWhatsAppUrl(client);
                return (
                  <article
                    key={client.id}
                    className="flex flex-col border border-line bg-white p-5"
                  >
                    <p className="font-display text-xl text-navy">
                      {client.name}
                    </p>
                    <p className="mt-1 text-sm text-navy">
                      <a
                        href={`tel:${client.phone.replace(/\s/g, "")}`}
                        className="hover:text-gold-dim"
                      >
                        {client.phone}
                      </a>
                    </p>

                    <div className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
                      <div className="flex justify-between gap-3">
                        <span className="text-muted">Заказов</span>
                        <span className="text-navy">{client.ordersCount}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted">Сумма</span>
                        <span className="text-right text-navy">
                          {client.spentByCurrency && client.spentByCurrency.length > 1
                            ? client.spentByCurrency
                                .map((b) => formatPrice(b.total, b.symbol))
                                .join(" · ")
                            : formatPrice(client.totalSpent, client.currency)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-muted">Последний заказ</span>
                        <span className="text-right text-navy">
                          {client.lastOrderAt
                            ? formatDate(client.lastOrderAt)
                            : "—"}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-col gap-2">
                      {whatsappUrl && (
                        <a
                          href={whatsappUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="bg-[#25D366] px-3 py-2 text-center text-sm text-white transition hover:opacity-90"
                        >
                          WhatsApp
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void removeClient(client.id)}
                        className="border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50"
                      >
                        Удалить
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {tab === "products" && (
        <>
          <ResourceErrorView
            state={productsState}
            onRetry={() => void loadProducts()}
          />
          <form
            onSubmit={saveProduct}
            className="border border-line bg-white p-6 md:p-8"
          >
            <h2 className="font-display text-2xl text-navy">
              {editingId ? "Редактировать товар" : "Новый товар"}
            </h2>
            <div className="mt-6 grid gap-4 md:grid-cols-2">
              <label className="block md:col-span-2">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Название
                </span>
                <input
                  value={form.title}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, title: e.target.value }))
                  }
                  required
                  className="w-full border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block md:col-span-2">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Описание
                </span>
                <textarea
                  value={form.description}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, description: e.target.value }))
                  }
                  required
                  rows={4}
                  className="w-full resize-none border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Цена
                </span>
                <input
                  type="number"
                  min={0}
                  value={form.price}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, price: e.target.value }))
                  }
                  required
                  className="w-full border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Валюта
                </span>
                <select
                  value={form.currency}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      currency: e.target.value as DisplayCurrency,
                    }))
                  }
                  className="w-full border border-line bg-white px-4 py-3 outline-none focus:border-gold"
                >
                  {CURRENCIES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.labelRu} ({item.symbol})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Тип
                </span>
                <select
                  value={form.type}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      type: e.target.value === "product" ? "product" : "service",
                    }))
                  }
                  className="w-full border border-line bg-white px-4 py-3 outline-none focus:border-gold"
                >
                  <option value="service">Услуга</option>
                  <option value="product">Товар</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Формат
                </span>
                <input
                  value={form.format}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, format: e.target.value }))
                  }
                  placeholder="Онлайн / офис"
                  className="w-full border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Срок
                </span>
                <input
                  value={form.duration}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, duration: e.target.value }))
                  }
                  placeholder="45–60 минут"
                  className="w-full border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block md:col-span-2">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  Что входит (каждый пункт с новой строки)
                </span>
                <textarea
                  value={form.includes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, includes: e.target.value }))
                  }
                  rows={4}
                  className="w-full resize-none border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="block md:col-span-2">
                <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
                  URL изображения (необязательно)
                </span>
                <input
                  value={form.image}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, image: e.target.value }))
                  }
                  placeholder="https://... или /images/..."
                  className="w-full border border-line px-4 py-3 outline-none focus:border-gold"
                />
              </label>
              <label className="flex items-center gap-3 md:col-span-2">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, active: e.target.checked }))
                  }
                />
                <span className="text-sm text-navy">Показывать на сайте</span>
              </label>
            </div>
            {error && <p className="mt-4 text-sm text-red-700">{error}</p>}
            <div className="mt-6 flex gap-3">
              <button
                type="submit"
                disabled={loading}
                className="bg-navy px-5 py-3 text-sm text-white disabled:opacity-50"
              >
                {editingId ? "Сохранить" : "Добавить"}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="border border-line px-5 py-3 text-sm text-muted"
                >
                  Отмена
                </button>
              )}
            </div>
          </form>

          <div className="space-y-3">
            {(() => {
              const activeProducts = products.filter((p) => p.active);
              const selectedActiveIds = Object.keys(selectedProductQtys).filter(
                (id) => activeProducts.some((p) => p.id === id)
              );
              return (
                <div className="flex flex-wrap items-center justify-between gap-3 border border-line bg-ivory/70 px-5 py-3.5">
                  <div>
                    <p className="text-sm font-medium text-navy">
                      Документы по каталогу ({activeProducts.length} активных)
                    </p>
                    <p className="text-xs text-muted">
                      Отметьте активные услуги для коммерческого предложения или сформируйте прайс-лист
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <PdfButton
                      label={
                        selectedActiveIds.length > 0
                          ? `Прайс-лист выбранных (${selectedActiveIds.length})`
                          : "Прайс-лист PDF"
                      }
                      disabled={activeProducts.length === 0}
                      onClick={() =>
                        setPdfModal({
                          templateId: "price_list",
                          source:
                            selectedActiveIds.length > 0
                              ? {
                                  type: "catalog",
                                  mode: "selected",
                                  productIds: selectedActiveIds,
                                }
                              : { type: "catalog", mode: "all_active" },
                        })
                      }
                    />
                    {selectedActiveIds.length > 0 && (
                      <PdfButton
                        label="Весь прайс-лист PDF"
                        onClick={() =>
                          setPdfModal({
                            templateId: "price_list",
                            source: { type: "catalog", mode: "all_active" },
                          })
                        }
                      />
                    )}
                    <PdfButton
                      variant="primary"
                      label={
                        selectedActiveIds.length > 0
                          ? `КП PDF (${selectedActiveIds.length})`
                          : "КП PDF"
                      }
                      disabled={selectedActiveIds.length === 0}
                      onClick={() =>
                        setPdfModal({
                          templateId: "quote",
                          source: {
                            type: "products",
                            items: selectedActiveIds.map((productId) => ({
                              productId,
                              qty: selectedProductQtys[productId] || 1,
                            })),
                          },
                        })
                      }
                    />
                    <button
                      type="button"
                      disabled={selectedActiveIds.length === 0}
                      onClick={() => createInvoiceFromProducts(selectedActiveIds)}
                      className="border border-navy/25 bg-white px-3 py-2 text-sm text-navy transition hover:border-gold hover:text-gold-dim disabled:opacity-45"
                    >
                      {selectedActiveIds.length > 0
                        ? `Счёт на оплату (${selectedActiveIds.length})`
                        : "Счёт на оплату"}
                    </button>
                    {selectedActiveIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedProductQtys({})}
                        className="border border-line bg-white px-3 py-2 text-sm text-muted hover:border-navy hover:text-navy"
                      >
                        Снять выбор
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {(() => {
              const quoteSelectionFull =
                products.filter((p) => p.active && selectedProductQtys[p.id])
                  .length >= MAX_QUOTE_ITEMS;
              return products.map((product) => {
              const selectedQty = selectedProductQtys[product.id];
              const isSelected = Boolean(selectedQty && product.active);
              return (
                <div
                  key={product.id}
                  className={`flex flex-col gap-4 border bg-white p-5 md:flex-row md:items-center md:justify-between ${
                    isSelected ? "border-gold ring-1 ring-gold/40" : "border-line"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      disabled={
                        !product.active || (!isSelected && quoteSelectionFull)
                      }
                      checked={isSelected}
                      onChange={() => toggleProductSelection(product.id)}
                      title={
                        !isSelected && quoteSelectionFull
                          ? `В коммерческом предложении не более ${MAX_QUOTE_ITEMS} позиций`
                          : undefined
                      }
                      aria-label={`Выбрать услугу ${product.title} для КП или прайс-листа`}
                      className="mt-1.5 shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    <div>
                      <p className="font-display text-xl text-navy">
                        {product.title}
                      </p>
                      <p className="mt-1 text-sm text-muted line-clamp-2">
                        {product.description}
                      </p>
                      <p className="mt-2 text-sm text-navy">
                        {formatPrice(product.price, product.currency)}
                        <span className="ml-2 text-muted">
                          · {product.type === "product" ? "Товар" : "Услуга"}
                        </span>
                        {!product.active && (
                          <span className="ml-2 text-muted">(скрыт)</span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isSelected && (
                      <label className="flex items-center gap-1.5 border border-line bg-ivory/60 px-2.5 py-1.5 text-xs text-navy">
                        <span>Кол-во:</span>
                        <input
                          type="number"
                          min={1}
                          max={99}
                          value={selectedQty}
                          onChange={(e) =>
                            setSelectedProductQty(
                              product.id,
                              Number(e.target.value)
                            )
                          }
                          className="w-12 border border-line bg-white px-1.5 py-0.5 text-center text-sm outline-none focus:border-gold"
                        />
                      </label>
                    )}
                    {product.active && (
                      <PdfButton
                        label="КП PDF"
                        onClick={() =>
                          setPdfModal({
                            templateId: "quote",
                            source: {
                              type: "products",
                              items: [{ productId: product.id, qty: 1 }],
                            },
                          })
                        }
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => startEdit(product)}
                      className="border border-line px-4 py-2 text-sm hover:border-gold"
                    >
                      Изменить
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeProduct(product.id)}
                      className="border border-red-200 px-4 py-2 text-sm text-red-700 hover:bg-red-50"
                    >
                      Удалить
                    </button>
                  </div>
                </div>
              );
            });
            })()}
            {productsState.status === "loading" && !productsState.loadedOnce && (
              <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
                Загрузка каталога…
              </p>
            )}
            {productsState.status === "empty" && (
              <p className="text-sm text-muted">Пока нет товаров</p>
            )}
          </div>
        </>
      )}

      {tab === "invoices" && (
        <InvoicesTab
          catalog={products}
          intent={invoicesIntent}
          onIntentHandled={clearInvoicesIntent}
          onUnauthorized={handleUnauthorized}
        />
      )}

      {tab === "integrations" && (
        <IntegrationsTab onUnauthorized={handleUnauthorized} />
      )}

      {tab === "system" && (
        <SystemHealthTab onUnauthorized={handleUnauthorized} />
      )}

      {tab === "settings" && (
        <CompanySettingsPanel onUnauthorized={handleUnauthorized} />
      )}

      {pdfModal && (
        <PdfDialog
          open={Boolean(pdfModal)}
          templateId={pdfModal.templateId}
          source={pdfModal.source}
          initialCustomerName={pdfModal.initialCustomerName}
          onClose={() => setPdfModal(null)}
          onUnauthorized={() => {
            setPdfModal(null);
            setAuthed(false);
          }}
        />
      )}
    </div>
  );
}
