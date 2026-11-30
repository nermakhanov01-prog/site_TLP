"use client";

import { FormEvent, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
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
    "idle" | "loading" | "phone" | "success" | "error"
  >("idle");
  const idempotencyKeyRef = useRef<string>(makeQuizLeadKey());
  const submittingRef = useRef(false);

  const isContactStep = step >= questions.length;
  const progress = useMemo(
    () => Math.round(((step + 1) / (questions.length + 1)) * 100),
    [step, questions.length]
  );

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;

    if (!name.trim() || !isValidKzPhone(phone)) {
      setStatus("phone");
      return;
    }

    submittingRef.current = true;
    setStatus("loading");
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
      if (!res.ok) throw new Error("fail");
      idempotencyKeyRef.current = makeQuizLeadKey();
      setStatus("success");
    } catch {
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
                  onClick={() =>
                    setAnswers((prev) => ({
                      ...prev,
                      [questions[step].id]: option,
                    }))
                  }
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
                onChange={(e) => setName(e.target.value)}
                required
                className={fieldControlClass}
              />
            </Field>
            <Field label={dict.quiz.phoneLabel}>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                inputMode="tel"
                placeholder="+7 7XX XXX XX XX"
                className={fieldControlClass}
              />
            </Field>
          </div>
          {status === "phone" && (
            <p className="mt-4 text-sm text-red-700">
              {dict.cart.checkoutPhoneError}
            </p>
          )}
          {status === "error" && (
            <p className="mt-4 text-sm text-red-700">{dict.form.error}</p>
          )}
          <div className="mt-8 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="text-sm text-muted"
            >
              {dict.quiz.back}
            </button>
            <Button type="submit" disabled={status === "loading"}>
              {status === "loading" ? "..." : dict.quiz.submit}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
