import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { deleteClient } from "@/lib/clients";
import { enforceRateLimit, rejectCrossOrigin } from "@/lib/http";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: NextRequest, { params }: Params) {
  const limited = enforceRateLimit(request, "admin-clients-write", 60, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const { id } = await params;
  const deleted = await deleteClient(id);
  if (!deleted) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
