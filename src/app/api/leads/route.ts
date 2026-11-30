import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { enforceRateLimit } from "@/lib/http";
import { getLeads } from "@/lib/leads";

export async function GET(request: NextRequest) {
  const limited = enforceRateLimit(request, "admin-leads-read", 120, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await getLeads(), {
    headers: { "Cache-Control": "no-store" },
  });
}
