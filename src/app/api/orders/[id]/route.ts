import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import {
  InvalidJsonError,
  enforceRateLimit,
  invalidJsonResponse,
  readJsonObject,
  rejectCrossOrigin,
} from "@/lib/http";
import {
  deleteOrder,
  isOrderStatus,
  updateOrderStatus,
} from "@/lib/orders";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Params) {
  const limited = enforceRateLimit(request, "admin-orders-write", 60, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(request, { maxBytes: 16_384 });
  } catch (err) {
    if (err instanceof InvalidJsonError) return invalidJsonResponse();
    throw err;
  }

  const { id } = await params;
  const status = body.status;
  const ifUpdatedAt =
    typeof body.ifUpdatedAt === "string" ? body.ifUpdatedAt : undefined;

  if (!isOrderStatus(status)) {
    return NextResponse.json({ error: "invalid_status" }, { status: 400 });
  }

  try {
    const order = await updateOrderStatus(id, status, { ifUpdatedAt });
    if (!order) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json(order);
  } catch (error) {
    if (error instanceof Error && error.message === "conflict") {
      return NextResponse.json({ error: "conflict" }, { status: 409 });
    }
    console.error("[api/orders/[id]]", error);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const limited = enforceRateLimit(request, "admin-orders-write", 60, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const { id } = await params;
  try {
    const deleted = await deleteOrder(id);
    if (!deleted) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && error.message === "has_invoices") {
      return NextResponse.json({ error: "has_invoices" }, { status: 409 });
    }
    console.error("[api/orders/[id]]", error);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
