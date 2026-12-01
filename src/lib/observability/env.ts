/**
 * Startup & runtime environment configuration validator.
 * Explicitly separates required core security settings from optional integrations,
 * and NEVER returns or logs raw secret values.
 */

export type EnvItemStatus = "ok" | "missing_optional" | "misconfigured" | "missing_required";

export type EnvCheckItem = {
  name: string;
  group: "core" | "security" | "integration" | "infrastructure";
  required: boolean;
  status: EnvItemStatus;
  detail: string;
};

export type IntegrationConfigReadiness = {
  bitrix24: "configured" | "not_configured" | "misconfigured";
  telegram: "configured" | "not_configured" | "misconfigured";
  openai: "configured" | "not_configured" | "misconfigured";
  alertWebhook: "configured" | "not_configured" | "misconfigured";
};

export type EnvValidationReport = {
  checkedAt: string;
  nodeEnv: string;
  ok: boolean;
  requiredErrors: string[];
  warnings: string[];
  items: EnvCheckItem[];
  integrations: IntegrationConfigReadiness;
};

const PLACEHOLDER_SECRETS = new Set([
  "change-me",
  "change-me-to-a-long-random-string",
  "changeme",
  "secret",
  "password",
  "admin",
  "123456",
]);

function isValidHttpsUrl(raw: string, allowHttpLocalhost = false): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return true;
    if (
      allowHttpLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function validateEnvironment(
  env: NodeJS.ProcessEnv = process.env
): EnvValidationReport {
  const nodeEnv = (env.NODE_ENV || "development").trim();
  const isProd = nodeEnv === "production";
  const items: EnvCheckItem[] = [];
  const requiredErrors: string[] = [];
  const warnings: string[] = [];

  // 1. Admin Auth (required in production)
  const adminPassword = env.ADMIN_PASSWORD?.trim() || "";
  if (!adminPassword) {
    const status: EnvItemStatus = isProd ? "missing_required" : "misconfigured";
    items.push({
      name: "ADMIN_PASSWORD",
      group: "security",
      required: isProd,
      status,
      detail: isProd
        ? "Не задан обязательный пароль администратора в production."
        : "Не задан (в development админ-вход заблокирован до настройки).",
    });
    if (isProd) requiredErrors.push("ADMIN_PASSWORD");
    else warnings.push("ADMIN_PASSWORD не задан");
  } else if (isProd && PLACEHOLDER_SECRETS.has(adminPassword.toLowerCase())) {
    items.push({
      name: "ADMIN_PASSWORD",
      group: "security",
      required: true,
      status: "misconfigured",
      detail: "Используется шаблонное значение из .env.example.",
    });
    requiredErrors.push("ADMIN_PASSWORD");
  } else {
    items.push({
      name: "ADMIN_PASSWORD",
      group: "security",
      required: isProd,
      status: "ok",
      detail: "Задан",
    });
  }

  const sessionSecret = env.ADMIN_SESSION_SECRET?.trim() || "";
  if (!sessionSecret) {
    const status: EnvItemStatus = isProd ? "missing_required" : "misconfigured";
    items.push({
      name: "ADMIN_SESSION_SECRET",
      group: "security",
      required: isProd,
      status,
      detail: isProd
        ? "Не задан обязательный секрет подписи сессий администратора."
        : "Не задан (в production обязателен, >= 32 символов).",
    });
    if (isProd) requiredErrors.push("ADMIN_SESSION_SECRET");
    else warnings.push("ADMIN_SESSION_SECRET не задан");
  } else if (
    isProd &&
    (sessionSecret.length < 32 ||
      PLACEHOLDER_SECRETS.has(sessionSecret.toLowerCase()))
  ) {
    items.push({
      name: "ADMIN_SESSION_SECRET",
      group: "security",
      required: true,
      status: "misconfigured",
      detail: "Слишком короткий (<32 символов) или шаблонный секрет.",
    });
    requiredErrors.push("ADMIN_SESSION_SECRET");
  } else {
    items.push({
      name: "ADMIN_SESSION_SECRET",
      group: "security",
      required: isProd,
      status: "ok",
      detail: "Задан",
    });
  }

  // 2. Bitrix24 (optional integration)
  const bitrixUrl = env.BITRIX24_WEBHOOK_URL?.trim() || "";
  let bitrixStatus: IntegrationConfigReadiness["bitrix24"] = "not_configured";
  if (!bitrixUrl) {
    items.push({
      name: "BITRIX24_WEBHOOK_URL",
      group: "integration",
      required: false,
      status: "missing_optional",
      detail: "Не задан — интеграция Bitrix24 не активна.",
    });
  } else if (!isValidHttpsUrl(bitrixUrl)) {
    bitrixStatus = "misconfigured";
    items.push({
      name: "BITRIX24_WEBHOOK_URL",
      group: "integration",
      required: false,
      status: "misconfigured",
      detail: "Некорректный URL вебхука (требуется https://).",
    });
    warnings.push("BITRIX24_WEBHOOK_URL имеет некорректный формат");
  } else {
    bitrixStatus = "configured";
    items.push({
      name: "BITRIX24_WEBHOOK_URL",
      group: "integration",
      required: false,
      status: "ok",
      detail: "Настроен",
    });
  }

  // 3. Telegram (optional integration; both token & chat ID required together)
  const tgToken = env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const tgChat = env.TELEGRAM_CHAT_ID?.trim() || "";
  let telegramStatus: IntegrationConfigReadiness["telegram"] = "not_configured";
  if (!tgToken && !tgChat) {
    items.push({
      name: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID",
      group: "integration",
      required: false,
      status: "missing_optional",
      detail: "Не заданы — уведомления Telegram не активны.",
    });
  } else if (!tgToken || !tgChat) {
    telegramStatus = "misconfigured";
    items.push({
      name: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID",
      group: "integration",
      required: false,
      status: "misconfigured",
      detail: "Задана только часть параметров Telegram (нужны оба).",
    });
    warnings.push("Telegram настроен неполностью");
  } else {
    telegramStatus = "configured";
    items.push({
      name: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID",
      group: "integration",
      required: false,
      status: "ok",
      detail: "Настроены",
    });
  }

  // 4. OpenAI (optional integration)
  const openaiKey = env.OPENAI_API_KEY?.trim() || "";
  const openaiBase = env.OPENAI_BASE_URL?.trim() || "";
  let openaiStatus: IntegrationConfigReadiness["openai"] = "not_configured";
  if (!openaiKey) {
    items.push({
      name: "OPENAI_API_KEY",
      group: "integration",
      required: false,
      status: "missing_optional",
      detail: "Не задан — AI-консультант работает в локальном fallback-режиме.",
    });
  } else if (openaiBase && !isValidHttpsUrl(openaiBase, true)) {
    openaiStatus = "misconfigured";
    items.push({
      name: "OPENAI_API_KEY / OPENAI_BASE_URL",
      group: "integration",
      required: false,
      status: "misconfigured",
      detail: "OPENAI_BASE_URL имеет некорректный формат.",
    });
    warnings.push("OPENAI_BASE_URL имеет некорректный формат");
  } else {
    openaiStatus = "configured";
    items.push({
      name: "OPENAI_API_KEY",
      group: "integration",
      required: false,
      status: "ok",
      detail: `Настроен (модель: ${env.OPENAI_MODEL?.trim() || "gpt-4o-mini"})`,
    });
  }

  // 5. Independent Alert Webhook (optional)
  const alertWebhook = env.ALERT_WEBHOOK_URL?.trim() || "";
  let alertWebhookStatus: IntegrationConfigReadiness["alertWebhook"] = "not_configured";
  if (!alertWebhook) {
    items.push({
      name: "ALERT_WEBHOOK_URL",
      group: "infrastructure",
      required: false,
      status: "missing_optional",
      detail: "Не задан — оповещения пишутся в JSON-логи и панель администратора.",
    });
  } else if (!isValidHttpsUrl(alertWebhook, !isProd)) {
    alertWebhookStatus = "misconfigured";
    items.push({
      name: "ALERT_WEBHOOK_URL",
      group: "infrastructure",
      required: false,
      status: "misconfigured",
      detail: "Некорректный URL для оповещений (в production требуется https://).",
    });
    warnings.push("ALERT_WEBHOOK_URL имеет некорректный формат");
  } else {
    alertWebhookStatus = "configured";
    items.push({
      name: "ALERT_WEBHOOK_URL",
      group: "infrastructure",
      required: false,
      status: "ok",
      detail: "Настроен (независимый канал оповещений)",
    });
  }

  // 6. CSP mode
  const cspMode = (env.CSP_MODE || "report-only").trim().toLowerCase();
  if (cspMode !== "report-only" && cspMode !== "enforce") {
    items.push({
      name: "CSP_MODE",
      group: "security",
      required: false,
      status: "misconfigured",
      detail: "Допустимые значения: report-only | enforce (используется report-only).",
    });
    warnings.push("CSP_MODE имеет неизвестное значение");
  } else {
    items.push({
      name: "CSP_MODE",
      group: "security",
      required: false,
      status: "ok",
      detail: cspMode === "enforce" ? "Режим: enforce" : "Режим: report-only (безопасная проверка)",
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    nodeEnv,
    ok: requiredErrors.length === 0,
    requiredErrors,
    warnings,
    items,
    integrations: {
      bitrix24: bitrixStatus,
      telegram: telegramStatus,
      openai: openaiStatus,
      alertWebhook: alertWebhookStatus,
    },
  };
}
