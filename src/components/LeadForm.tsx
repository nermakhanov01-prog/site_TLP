"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
import {
  formatErrorWithRequestId,
  localizedStatusMessage,
  parseApiErrorResponse,
  parseNetworkError,
  type ParsedApiError,
} from "@/lib/api/client";
import { Dictionary } from "@/lib/i18n";
import { generateSecureId } from "@/lib/id";
import { isValidKzPhone } from "@/lib/phone";
import { Locale } from "@/lib/site";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

function makeLeadKey() {
  return generateSecureId("lead-");
}

export function LeadForm({ locale, dict }: Props) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<
    "idle" | "loading" | "phone" | "rate_limited" | "success" | "error"
  >("idle");
  const [errorInfo, setErrorInfo] = useState<ParsedApiError | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const idempotencyKeyRef = useRef<string>(makeLeadKey());
  const needsFreshKeyOnEditRef = useRef(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = window.setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [retryCountdown]);

  function onFieldEdit() {
    if (needsFreshKeyOnEditRef.current) {
      idempotencyKeyRef.current = makeLeadKey();
      needsFreshKeyOnEditRef.current = false;
    }
    if (status === "phone") setStatus("idle");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current || retryCountdown > 0) return;

    if (!name.trim()) {
      setStatus("phone");
      setErrorInfo({
        status: 400,
        code: "invalid_fields",
        message: dict.form.nameRequired,
        retryable: false,
        fieldErrors: { name: dict.form.nameRequired },
      });
      return;
    }

    if (!isValidKzPhone(phone)) {
      setStatus("phone");
      setErrorInfo({
        status: 400,
        code: "invalid_fields",
        message: dict.cart.checkoutPhoneError,
        retryable: false,
        fieldErrors: { phone: dict.cart.checkoutPhoneError },
      });
      return;
    }

    submittingRef.current = true;
    setStatus("loading");
    setErrorInfo(null);
    try {
      const res = await fetch("/api/lead", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim(),
          message: message.trim(),
          locale,
          source: "contacts",
          idempotencyKey: idempotencyKeyRef.current,
        }),
      });

      if (res.status === 429) {
        const parsed = await parseApiErrorResponse(res, locale);
        const waitSec = parsed.retryAfterSec ?? 60;
        setRetryCountdown(waitSec);
        setErrorInfo(parsed);
        setStatus("rate_limited");
        return;
      }

      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, locale);
        if (res.status === 400 && parsed.code === "invalid_fields") {
          needsFreshKeyOnEditRef.current = true;
          setErrorInfo(parsed);
          setStatus("phone");
          return;
        }
        if (res.status >= 400 && res.status < 500) {
          needsFreshKeyOnEditRef.current = true;
        }
        // Preserve all user-entered fields on error!
        setErrorInfo(parsed);
        setStatus("error");
        return;
      }

      idempotencyKeyRef.current = makeLeadKey();
      needsFreshKeyOnEditRef.current = false;
      setStatus("success");
      setName("");
      setPhone("");
      setMessage("");
    } catch (err) {
      // Preserve all user-entered fields + keep idempotency key for safe retry
      setErrorInfo(parseNetworkError(err, locale));
      setStatus("error");
    } finally {
      submittingRef.current = false;
    }
  }

  if (status === "success") {
    return (
      <div className="border border-line bg-white px-6 py-10 text-center md:px-8">
        <p className="font-display text-3xl text-navy">
          {dict.contacts.formSuccess}
        </p>
      </div>
    );
  }

  const rateLimitMessage =
    retryCountdown > 0
      ? localizedStatusMessage(429, locale, retryCountdown)
      : errorInfo?.message || localizedStatusMessage(429, locale);

  return (
    <form
      onSubmit={onSubmit}
      className="border border-line bg-white px-6 py-8 md:px-8"
    >
      <h2 className="font-display text-3xl text-navy">
        {dict.contacts.formTitle}
      </h2>
      <div className="mt-6 space-y-4">
        <Field label={dict.contacts.formName}>
          <input
            value={name}
            onChange={(e) => {
              onFieldEdit();
              setName(e.target.value);
            }}
            required
            className={fieldControlClass}
          />
        </Field>
        <Field label={dict.contacts.formPhone}>
          <input
            value={phone}
            onChange={(e) => {
              onFieldEdit();
              setPhone(e.target.value);
            }}
            required
            inputMode="tel"
            autoComplete="tel"
            maxLength={32}
            placeholder={dict.form.phonePlaceholder}
            className={fieldControlClass}
          />
        </Field>
        <Field label={dict.contacts.formMessage}>
          <textarea
            value={message}
            onChange={(e) => {
              onFieldEdit();
              setMessage(e.target.value);
            }}
            rows={4}
            className={`${fieldControlClass} resize-none`}
          />
        </Field>
      </div>
      {status === "phone" && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {errorInfo?.fieldErrors?.phone ||
            errorInfo?.fieldErrors?.name ||
            dict.cart.checkoutPhoneError}
        </p>
      )}
      {status === "rate_limited" && (
        <p
          role="alert"
          className="mt-4 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {rateLimitMessage}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {errorInfo ? formatErrorWithRequestId(errorInfo) : dict.form.error}
        </p>
      )}
      <Button
        type="submit"
        fullWidth
        className="mt-6"
        disabled={status === "loading" || retryCountdown > 0}
      >
        {status === "loading"
          ? "..."
          : retryCountdown > 0
            ? locale === "kk"
              ? `Қайталау (${retryCountdown} с)`
              : `Повторить (${retryCountdown} с)`
            : dict.contacts.formSubmit}
      </Button>
    </form>
  );
}
