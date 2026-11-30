import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { parseSupportedCurrency } from "@/lib/currency";
import {
  InvalidJsonError,
  enforceRateLimit,
  invalidJsonResponse,
  readJsonObject,
  rejectCrossOrigin,
} from "@/lib/http";
import { createProduct, getProducts } from "@/lib/products";
import { normalizeIncludes, validateProductImageUrl } from "@/lib/product-utils";

function revalidateCatalogPages() {
  revalidateTag("products");
  revalidatePath("/ru");
  revalidatePath("/kk");
  revalidatePath("/ru/shop");
  revalidatePath("/kk/shop");
  revalidatePath("/[locale]/shop/[id]", "page");
  revalidatePath("/sitemap.xml");
}

export async function GET(request: NextRequest) {
  const all = request.nextUrl.searchParams.get("all") === "1";
  if (all) {
    const limited = enforceRateLimit(request, "admin-products-read", 120, 60_000);
    if (limited) return limited;

    const ok = await isAdminAuthenticated(request);
    if (!ok) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    return NextResponse.json(await getProducts(), {
      headers: { "Cache-Control": "no-store" },
    });
  }
  // Read live catalog directly from SQLite WAL so CartProvider & CheckoutModal always see
  // immediate price/availability truth across all workers without cache lag.
  const active = (await getProducts()).filter((p) => p.active);
  return NextResponse.json(active, {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  const limited = enforceRateLimit(request, "admin-products-write", 60, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(request, { maxBytes: 65_536 });
  } catch (err) {
    if (err instanceof InvalidJsonError) return invalidJsonResponse();
    throw err;
  }

  const title = String(body.title || "").trim();
  const description = String(body.description || "").trim();
  const price = Number(body.price);
  const currency =
    body.currency === undefined || body.currency === ""
      ? "₸"
      : parseSupportedCurrency(body.currency);
  if (!currency) {
    return NextResponse.json({ error: "invalid_currency" }, { status: 400 });
  }
  const type = body.type === "product" ? "product" : "service";
  const rawImage = body.image === undefined ? "" : body.image;
  const image = validateProductImageUrl(rawImage);
  if (image === null) {
    return NextResponse.json({ error: "invalid_image_url" }, { status: 400 });
  }

  const cover = String(body.cover || "").trim();
  const format = String(body.format || "").trim();
  const duration = String(body.duration || "").trim();
  const includes = normalizeIncludes(
    typeof body.includes === "string"
      ? body.includes.split("\n")
      : body.includes
  );
  const active = body.active !== false;

  if (!title || !description || !Number.isFinite(price) || price < 0) {
    return NextResponse.json({ error: "invalid_fields" }, { status: 400 });
  }

  const product = await createProduct({
    title,
    description,
    price,
    currency,
    type,
    image,
    cover,
    format,
    duration,
    includes,
    active,
  });

  revalidateCatalogPages();
  return NextResponse.json(product, { status: 201 });
}
