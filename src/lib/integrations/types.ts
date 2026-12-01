export const OUTBOX_STATUSES = [
  "pending",
  "processing",
  "delivered",
  "retry_scheduled",
  "failed",
  "configuration_required",
  "delivery_unknown",
] as const;

export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const OUTBOX_DESTINATIONS = ["bitrix24", "telegram"] as const;
export type OutboxDestination = (typeof OUTBOX_DESTINATIONS)[number];

export const OUTBOX_EVENT_TYPES = ["lead.created", "order.created"] as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

export type OutboxTriggerSource =
  | "worker"
  | "manual_retry"
  | "reconcile"
  | "recovery"
  | "manual_confirm";

export type OutboxAttemptOutcome =
  | "delivered"
  | "retry_scheduled"
  | "failed"
  | "configuration_required"
  | "delivery_unknown"
  | "reconciled_delivered"
  | "reconciled_absent"
  | "manual_delivered";

export type OutboxTask = {
  id: string;
  eventType: OutboxEventType;
  destination: OutboxDestination;
  entityId: string;
  status: OutboxStatus;
  idempotencyKey: string;
  attemptCount: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  externalId: string | null;
  lockedUntil: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  /** Computed server-side: true when `status === "processing"` and `lockedUntil <= now` */
  isStuck: boolean;
  /** Minimal entity context resolved at read time (not duplicated in outbox storage) */
  entitySummary?: {
    exists: boolean;
    label: string;
    createdAt?: string;
    sourceOrChannel?: string;
  };
};

export type OutboxAttempt = {
  id: number;
  outboxId: string;
  attemptNumber: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outcome: OutboxAttemptOutcome;
  httpStatus: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  externalId: string | null;
  triggerSource: OutboxTriggerSource;
};

export type OutboxSummary = {
  /** Waiting for delivery (`pending` + active `processing` + `retry_scheduled`) */
  waiting: number;
  pending: number;
  processing: number;
  retryScheduled: number;
  /** Confirmed deliveries (`delivered`) */
  delivered: number;
  /** Terminal + config errors (`failed` + `configuration_required`) */
  errors: number;
  failed: number;
  configurationRequired: number;
  /** Tasks stuck in `processing` with expired `locked_until` */
  stuck: number;
  /** Ambiguous deliveries requiring reconciliation (`delivery_unknown`) */
  deliveryUnknown: number;
  total: number;
};

export type ChannelConfigStatus = {
  bitrix24: {
    configured: boolean;
    host: string | null;
    reconcileSupportedHint: boolean;
    statusMessage: string;
  };
  telegram: {
    configured: boolean;
    statusMessage: string;
  };
};

export type BitrixLeadDeliveryPayload = {
  leadId: string;
  name: string;
  phone: string;
  message?: string;
  locale: string;
  source: string;
  answers?: Record<string, string>;
  createdAt: string;
};

export type TelegramNotificationPayload =
  | {
      kind: "lead";
      leadId: string;
      name: string;
      phone: string;
      message?: string;
      source: string;
      answers?: Record<string, string>;
    }
  | {
      kind: "order";
      orderId: string;
      customerName: string;
      customerPhone: string;
      channel: "whatsapp" | "telegram";
      items: Array<{ title: string; qty: number; price: number; currency: string }>;
      total: number;
      currency: string;
    };

export type AdapterDeliveryResult =
  | {
      kind: "delivered";
      externalId: string | null;
      httpStatus?: number;
    }
  | {
      kind: "retryable";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
      retryAfterMs?: number;
    }
  | {
      kind: "failed";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
    }
  | {
      kind: "configuration_required";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
    }
  | {
      kind: "delivery_unknown";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
    };

export type BitrixReconcileResult =
  | {
      kind: "found";
      externalId: string;
      httpStatus?: number;
    }
  | {
      kind: "not_found";
      httpStatus?: number;
    }
  | {
      kind: "configuration_required";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
    }
  | {
      kind: "unavailable";
      errorCode: string;
      errorMessage: string;
      httpStatus?: number;
    };

export interface BitrixAdapter {
  sendLead(
    payload: BitrixLeadDeliveryPayload,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<AdapterDeliveryResult>;
  reconcileLead(
    leadId: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<BitrixReconcileResult>;
}

export interface TelegramAdapter {
  sendNotification(
    payload: TelegramNotificationPayload,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<AdapterDeliveryResult>;
}

export type OutboxAdapters = {
  bitrix24: BitrixAdapter;
  telegram: TelegramAdapter;
};
