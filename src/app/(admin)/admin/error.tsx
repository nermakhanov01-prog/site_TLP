"use client";

import { useEffect } from "react";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[admin-error]", error?.digest || error?.name || "Error");
  }, [error]);

  return (
    <div className="mx-auto max-w-xl border border-red-200 bg-white p-8 text-center">
      <p className="text-xs uppercase tracking-[0.2em] text-red-700">
        Сбой интерфейса админ-панели
      </p>
      <h1 className="mt-3 font-display text-3xl text-navy">
        Произошла ошибка при отображении раздела
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        Данные в базе не затронуты. Повторите загрузку раздела или обновите
        страницу браузера.
      </p>
      {error?.digest && (
        <p className="mt-3 font-mono text-xs text-muted">
          Код сбоя: {error.digest}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className="bg-navy px-5 py-2.5 text-sm text-white transition hover:opacity-90"
        >
          Повторить попытку
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="border border-line px-5 py-2.5 text-sm text-navy transition hover:border-navy"
        >
          Обновить страницу
        </button>
      </div>
    </div>
  );
}
