"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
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
import { Locale, site } from "@/lib/site";
import clsx from "clsx";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

function makeQuizLeadKey() {
  return generateSecureId("quiz-");
}

export function QuizForm({ locale, dict }: Props) {
  const questions = dict.quiz.questions;
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [status, setStatus] = useState<
    "idle" | "loading" | "phone" | "rate_limited" | "success" | "error"
  >("idle");
  const [errorInfo, setErrorInfo] = useState<ParsedApiError | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const idempotencyKeyRef = useRef<string>(makeQuizLeadKey());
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
      idempotencyKeyRef.current = makeQuizLeadKey();
      needsFreshKeyOnEditRef.current = false;
    }
    if (status === "phone") setStatus("idle");
  }

  const isContactStep = step >= questions.length;
  const progress = useMemo(
    () => Math.round(((step + 1) / (questions.length + 1)) * 100),
    [step, questions.length]
  );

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
          locale,
          source: "quiz",
          answers,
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
        // Preserve all answers, name, phone & step on error
        setErrorInfo(parsed);
        setStatus("error");
        return;
      }

      idempotencyKeyRef.current = makeQuizLeadKey();
      needsFreshKeyOnEditRef.current = false;
      setStatus("success");
    } catch (err) {
      // Preserve all entered data + idempotency key for safe retry
      setErrorInfo(parseNetworkError(err, locale));
      setStatus("error");
    } finally {
      submittingRef.current = false;
    }
  }

  if (status === "success") {
    return (
      <div className="mx-auto max-w-xl border border-line bg-white px-6 py-10 text-center md:px-10">
        <p className="font-display text-4xl text-navy">{dict.quiz.successTitle}</p>
        <p className="mt-4 text-muted">{dict.quiz.successText}</p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Button href={`/${locale}/shop`}>{dict.quiz.successShop}</Button>
          <Button
            href={site.whatsapp}
            variant="outline"
            target="_blank"
            rel="noopener noreferrer"
          >
            WhatsApp
          </Button>
        </div>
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
      className="mx-auto max-w-xl border border-line bg-white px-6 py-8 md:px-10 md:py-10"
    >
      <div className="mb-8 h-1 w-full overflow-hidden bg-line">
        <div
          className="h-full bg-gold transition-all duration-500"
          style={{ width: `${progress}%` }}
        />
      </div>

      {!isContactStep ? (
        <div key={questions[step].id} className="fade-up">
          <p className="text-xs uppercase tracking-[0.2em] text-muted">
            {step + 1} / {questions.length}
          </p>
          <h2 className="mt-3 font-display text-3xl text-navy md:text-4xl">
            {questions[step].question}
          </h2>
          <div className="mt-8 space-y-3">
            {questions[step].options.map((option) => {
              const selected = answers[questions[step].id] === option;
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => {
                    onFieldEdit();
                    setAnswers((prev) => ({
                      ...prev,
                      [questions[step].id]: option,
                    }));
                  }}
                  className={clsx(
                    "block w-full border px-4 py-3 text-left text-sm transition",
                    selected
                      ? "border-gold bg-gold/10 text-navy"
                      : "border-line text-ink hover:border-gold/60"
                  )}
                >
                  {option}
                </button>
              );
            })}
          </div>
          <div className="mt-8 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="text-sm text-muted disabled:opacity-30"
            >
              {dict.quiz.back}
            </button>
            <Button
              type="button"
              disabled={!answers[questions[step].id]}
              onClick={() => setStep((s) => s + 1)}
            >
              {dict.quiz.next}
            </Button>
          </div>
        </div>
      ) : (
        <div className="fade-up">
          <h2 className="font-display text-3xl text-navy md:text-4xl">
            {dict.quiz.submit}
          </h2>
          <p className="mt-3 text-sm text-muted">{dict.quiz.subtitle}</p>
          <div className="mt-8 space-y-4">
            <Field label={dict.quiz.nameLabel}>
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
            <Field label={dict.quiz.phoneLabel}>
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
          <div className="mt-8 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="text-sm text-muted"
            >
              {dict.quiz.back}
            </button>
            <Button
              type="submit"
              disabled={status === "loading" || retryCountdown > 0}
            >
              {status === "loading"
                ? "..."
                : retryCountdown > 0
                  ? locale === "kk"
                    ? `Қайталау (${retryCountdown} с)`
                    : `Повторить (${retryCountdown} с)`
                  : dict.quiz.submit}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
