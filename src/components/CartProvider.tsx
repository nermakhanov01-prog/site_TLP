"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  parseApiErrorResponse,
  parseNetworkError,
  type ParsedApiError,
} from "@/lib/api/client";
import { hasMixedCurrencies, sumMonetaryLines } from "@/lib/currency";
import { MAX_ORDER_ITEMS, MAX_QTY_PER_ITEM } from "@/lib/order-limits";
import type { Product } from "@/lib/product-utils";

export type CartItem = {
  id: string;
  title: string;
  price: number;
  currency: string;
  qty: number;
};

export type CatalogSyncStatus = "idle" | "loading" | "fresh" | "stale";

export type CatalogRefreshResult =
  | { ok: true; catalog: Product[] }
  | { ok: false; error: ParsedApiError };

type CartContextValue = {
  items: CartItem[];
  count: number;
  total: number;
  totalCurrency: string;
  /** Checkout is blocked: the server accepts one currency per order. */
  mixedCurrency: boolean;
  ready: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  unavailableNotice: boolean;
  clearUnavailableNotice: () => void;
  limitNotice: boolean;
  clearLimitNotice: () => void;
  catalogStatus: CatalogSyncStatus;
  catalogError: ParsedApiError | null;
  lastSyncedAt: string | null;
  refreshCatalog: () => Promise<CatalogRefreshResult>;
  /** Returns `false` when the cart already holds the maximum number of distinct items. */
  addItem: (product: Product, qty?: number) => boolean;
  removeItem: (id: string) => void;
  setQty: (id: string, qty: number) => void;
  clear: () => void;
};

const STORAGE_KEY = "turan_cart_v1";
const MAX_QTY = MAX_QTY_PER_ITEM;

const CartContext = createContext<CartContextValue | null>(null);

function parseCartJson(raw: string | null): CartItem[] {
  try {
    if (!raw) return [];
    const parsed = JSON.parse(raw) as CartItem[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.title === "string" &&
          typeof item.price === "number" &&
          typeof item.qty === "number" &&
          item.qty > 0
      )
      .slice(0, MAX_ORDER_ITEMS)
      .map((item) => ({
        ...item,
        qty: Math.min(MAX_QTY, Math.floor(item.qty)),
      }));
  } catch {
    return [];
  }
}

function loadCart(): CartItem[] {
  try {
    return parseCartJson(localStorage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [unavailableNotice, setUnavailableNotice] = useState(false);
  const [limitNotice, setLimitNotice] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState<CatalogSyncStatus>("idle");
  const [catalogError, setCatalogError] = useState<ParsedApiError | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const itemsRef = useRef<CartItem[]>([]);
  itemsRef.current = items;

  useEffect(() => {
    setItems(loadCart());
    setReady(true);

    // Keep open browser tabs in sync so one tab never overwrites items added in another.
    function onStorage(e: StorageEvent) {
      if (e.key !== STORAGE_KEY) return;
      setItems(parseCartJson(e.newValue));
    }

    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      const serialized = JSON.stringify(items);
      if (localStorage.getItem(STORAGE_KEY) !== serialized) {
        localStorage.setItem(STORAGE_KEY, serialized);
      }
    } catch {
      /* ignore quota / private mode errors */
    }
  }, [items, ready]);

  const refreshCatalog = useCallback(async (): Promise<CatalogRefreshResult> => {
    setCatalogStatus((prev) => (prev === "stale" ? "stale" : "loading"));
    try {
      const res = await fetch("/api/products", { cache: "no-store" });
      if (!res.ok) {
        const error = await parseApiErrorResponse(res, "ru");
        setCatalogStatus("stale");
        setCatalogError(error);
        return { ok: false, error };
      }

      const raw = await res.json();
      if (!Array.isArray(raw)) {
        const error: ParsedApiError = {
          status: 502,
          code: "invalid_catalog_response",
          message: "Сервер вернул некорректный формат каталога.",
          retryable: true,
        };
        setCatalogStatus("stale");
        setCatalogError(error);
        return { ok: false, error };
      }

      const catalog = raw as Product[];
      const byId = new Map(catalog.map((p) => [p.id, p]));

      setItems((prev) => {
        if (prev.length === 0) return prev;
        let removed = false;
        let changed = false;
        const next = prev
          .map((item) => {
            const product = byId.get(item.id);
            if (!product || !product.active) {
              removed = true;
              changed = true;
              return null;
            }
            if (
              item.title !== product.title ||
              item.price !== product.price ||
              item.currency !== product.currency
            ) {
              changed = true;
            }
            return {
              ...item,
              title: product.title,
              price: product.price,
              currency: product.currency,
            };
          })
          .filter((item): item is CartItem => Boolean(item));

        if (removed) setUnavailableNotice(true);
        return changed ? next : prev;
      });

      setCatalogStatus("fresh");
      setCatalogError(null);
      setLastSyncedAt(new Date().toISOString());
      return { ok: true, catalog };
    } catch (err) {
      const error = parseNetworkError(err, "ru");
      setCatalogStatus("stale");
      setCatalogError(error);
      return { ok: false, error };
    }
  }, []);

  useEffect(() => {
    if (!ready || items.length === 0) return;
    void refreshCatalog();
  }, [ready, open, items.length, refreshCatalog]);

  const addItem = useCallback((product: Product, qty = 1) => {
    const add = Math.min(MAX_QTY, Math.max(1, Math.floor(qty)));
    const current = itemsRef.current;
    if (
      current.length >= MAX_ORDER_ITEMS &&
      !current.some((item) => item.id === product.id)
    ) {
      setLimitNotice(true);
      setOpen(true);
      return false;
    }
    setItems((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.id === product.id
            ? { ...item, qty: Math.min(MAX_QTY, item.qty + add) }
            : item
        );
      }
      return [
        ...prev,
        {
          id: product.id,
          title: product.title,
          price: product.price,
          currency: product.currency,
          qty: add,
        },
      ];
    });
    setOpen(true);
    return true;
  }, []);

  const removeItem = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const setQty = useCallback((id: string, qty: number) => {
    setItems((prev) => {
      if (qty <= 0) return prev.filter((item) => item.id !== id);
      return prev.map((item) =>
        item.id === id
          ? { ...item, qty: Math.min(MAX_QTY, Math.floor(qty)) }
          : item
      );
    });
  }, []);

  const clear = useCallback(() => setItems([]), []);
  const clearUnavailableNotice = useCallback(
    () => setUnavailableNotice(false),
    []
  );

  const count = useMemo(
    () => items.reduce((sum, item) => sum + item.qty, 0),
    [items]
  );

  const clearLimitNotice = useCallback(() => setLimitNotice(false), []);

  const monetary = useMemo(() => sumMonetaryLines(items), [items]);
  const mixedCurrency = useMemo(() => hasMixedCurrencies(items), [items]);
  const showLimitNotice = limitNotice && items.length >= MAX_ORDER_ITEMS;

  const value = useMemo(
    () => ({
      items,
      count,
      total: monetary.total,
      totalCurrency: monetary.currency,
      mixedCurrency,
      ready,
      open,
      setOpen,
      unavailableNotice,
      clearUnavailableNotice,
      limitNotice: showLimitNotice,
      clearLimitNotice,
      catalogStatus,
      catalogError,
      lastSyncedAt,
      refreshCatalog,
      addItem,
      removeItem,
      setQty,
      clear,
    }),
    [
      items,
      count,
      monetary.total,
      monetary.currency,
      mixedCurrency,
      ready,
      open,
      unavailableNotice,
      clearUnavailableNotice,
      showLimitNotice,
      clearLimitNotice,
      catalogStatus,
      catalogError,
      lastSyncedAt,
      refreshCatalog,
      addItem,
      removeItem,
      setQty,
      clear,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used within CartProvider");
  return ctx;
}
