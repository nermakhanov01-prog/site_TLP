"use client";

import { FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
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
    "idle" | "loading" | "phone" | "success" | "error"
  >("idle");
  const idempotencyKeyRef = useRef<string>(makeLeadKey());
  const submittingRef = useRef(false);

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
          message: message.trim(),
          locale,
          source: "contacts",
          idempotencyKey: idempotencyKeyRef.current,
        }),
      });
      if (!res.ok) throw new Error("fail");
      idempotencyKeyRef.current = makeLeadKey();
      setStatus("success");
      setName("");
      setPhone("");
      setMessage("");
    } catch {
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
            onChange={(e) => setName(e.target.value)}
            required
            className={fieldControlClass}
          />
        </Field>
        <Field label={dict.contacts.formPhone}>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
            inputMode="tel"
            placeholder="+7 7XX XXX XX XX"
            className={fieldControlClass}
          />
        </Field>
        <Field label={dict.contacts.formMessage}>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            className={`${fieldControlClass} resize-none`}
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
      <Button
        type="submit"
        fullWidth
        className="mt-6"
        disabled={status === "loading"}
      >
        {status === "loading" ? "..." : dict.contacts.formSubmit}
      </Button>
    </form>
  );
}
