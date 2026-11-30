import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { getClientsWithStats } from "@/lib/clients";
import { enforceRateLimit } from "@/lib/http";

export async function GET(request: NextRequest) {
  const limited = enforceRateLimit(request, "admin-clients-read", 120, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await getClientsWithStats(), {
    headers: { "Cache-Control": "no-store" },
  });
}
