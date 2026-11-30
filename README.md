# Turan Law Partners

Премиальный двуязычный сайт юридической компании (RU / KK) с воронкой квалификации заявок, каталогом услуг, корзиной и админкой.

## Стек

- Next.js 15 (App Router) + React 19
- TypeScript
- Tailwind CSS 4
- SQLite (`better-sqlite3`, режим WAL, ACID-транзакции) — `data/turan.db`
- Bitrix24 webhook + локальный резерв заявок

## Запуск

```bash
npm install
cp .env.example .env.local
# заполните ADMIN_PASSWORD и при необходимости Bitrix / OpenAI
npm run db:migrate   # перенесёт данные из data/*.json в data/turan.db (идемпотентно)
npm run dev
```

Откройте [http://localhost:3000](http://localhost:3000) — редирект на `/ru`.

## База данных SQLite

- Основной файл базы: `data/turan.db` (или путь из переменной `DATABASE_PATH`).
- Проверить состояние и число записей: `npm run db:status`.
- При первом запуске приложения база также автоматически инициализирует схему и импортирует legacy-данные из `data/*.json` (однократно, через таблицу `schema_migrations`).

### Резервные копии

- `npm run db:backup` — консистентная копия `data/turan.db` в `data/backups/` (работает при запущенном сайте, проверяется `integrity_check`, хранятся последние `BACKUP_KEEP`, по умолчанию 14).
- Запускайте по расписанию (cron), например раз в сутки, и копируйте `data/backups/` вне сервера.
- Старые `data/*.json` нужны только для первичного импорта. После бэкапа их лучше убрать из `data/`: при потере `turan.db` они повторно импортируют устаревшие данные.
- SQLite требует постоянного диска на одном сервере (не serverless).

## Переменные окружения

За reverse proxy установите `TRUST_PROXY_HEADERS=1` (прокси обязан перезаписывать `X-Real-IP`), иначе лимиты запросов и защита входа в админку работают по «отпечатку» браузера.

Админские API отклоняют запросы с чужим `Origin` (защита от CSRF), сравнивая его с `Host`. Поэтому прокси должен передавать исходный хост: в nginx — `proxy_set_header Host $host;` (или `X-Forwarded-Host` вместе с `TRUST_PROXY_HEADERS=1`).

См. `.env.example`. В production обязательны `ADMIN_PASSWORD` и `ADMIN_SESSION_SECRET`.

## Страницы

- `/ru`, `/kk` — главная
- `/ru/shop`, `/ru/shop/[id]` — каталог и карточка пакета
- `/ru/cart` — корзина
- `/ru/services` — услуги
- `/ru/quiz` — анкета квалификации
- `/ru/about` — о компании
- `/ru/contacts` — контакты и форма
- `/admin` — панель заказов / заявок / клиентов / товаров

## API

- `POST /api/lead` — заявки (quiz / contacts) → SQLite (`leads` + `clients`) + Bitrix24 / Telegram
- `GET/PATCH/DELETE /api/leads` — управление заявками в админке
- `POST /api/orders` — оформление заказа → SQLite (`orders` + `order_items` + `clients`)
- `GET/POST /api/products` — каталог (запись только для админа)
- `POST /api/chat` — AI-консультант
- `POST /api/admin/login` — вход в админку

## Контакты

- Тел.: +7 706 616 05 00
- Адрес: г. Астана, Коргалжынское шоссе 19Т, БЦ «Коргалжын», кабинет 209, сектор Б
