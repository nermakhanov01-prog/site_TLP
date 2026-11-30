"use client";

export function ModuleNotReady() {
  return (
    <div className="space-y-3 border border-amber-300 bg-amber-50 px-5 py-5 text-sm text-amber-950">
      <p className="font-medium">Модуль «Счета на оплату» ещё не активирован для этой базы данных.</p>
      <p>
        Таблицы счетов создаются отдельной миграцией, которая не запускается автоматически. Порядок:
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Проверка без изменений: <code>npm run db:invoices:status</code>
        </li>
        <li>
          Резервная копия и миграция: <code>npm run db:invoices:migrate</code> (копия создаётся
          автоматически перед изменениями)
        </li>
        <li>Откат при необходимости: <code>npm run db:invoices:rollback</code></li>
      </ol>
      <p className="text-xs">
        На рабочем сервере миграцию выполняйте только после отдельного разрешения владельца.
      </p>
    </div>
  );
}
