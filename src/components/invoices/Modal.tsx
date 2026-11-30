"use client";

import { useEffect, useRef } from "react";

const FOCUSABLE = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

type Props = {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  /** Higher stacking level for dialogs opened above another dialog. */
  nested?: boolean;
};

/** Accessible modal: Esc to close, focus trap, focus restore, scroll lock. */
export function Modal({ title, onClose, children, footer, wide, nested }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = rootRef.current;
    const firstField = root?.querySelector<HTMLElement>("[data-autofocus]") ?? root?.querySelector<HTMLElement>(FOCUSABLE);
    firstField?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(e: KeyboardEvent) {
      // The shared PDF dialog manages its own keyboard handling while it is open above us.
      if (document.querySelector("[data-pdf-dialog]")) return;
      if (e.key === "Escape") {
        // Only the top-most dialog reacts.
        const dialogs = document.querySelectorAll("[data-invoice-modal]");
        if (dialogs[dialogs.length - 1] !== rootRef.current) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !rootRef.current) return;
      const dialogs = document.querySelectorAll("[data-invoice-modal]");
      if (dialogs[dialogs.length - 1] !== rootRef.current) return;
      const items = Array.from(rootRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.getClientRects().length > 0
      );
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && rootRef.current.contains(active);
      if (e.shiftKey) {
        if (!inside || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      if (previous && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <div
      ref={rootRef}
      data-invoice-modal
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={`fixed inset-0 ${nested ? "z-[120]" : "z-[90]"} flex items-end justify-center p-2 sm:items-center sm:p-4`}
    >
      <button
        type="button"
        aria-label="Закрыть"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-navy/55"
      />
      <div
        className={`relative z-10 flex max-h-[94vh] w-full flex-col border border-line bg-white shadow-2xl ${
          wide ? "max-w-5xl" : "max-w-xl"
        }`}
      >
        <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
          <h2 className="font-display text-xl text-navy">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="border border-line px-3 py-1.5 text-sm text-muted hover:border-navy hover:text-navy"
          >
            Закрыть
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-ivory/60 px-5 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
