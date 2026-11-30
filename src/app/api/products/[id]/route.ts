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
import { deleteProduct, updateProduct } from "@/lib/products";
import { normalizeIncludes, validateProductImageUrl } from "@/lib/product-utils";

type Params = { params: Promise<{ id: string }> };

function revalidateCatalogPages(id: string) {
  revalidateTag("products");
  revalidatePath("/ru");
  revalidatePath("/kk");
  revalidatePath("/ru/shop");
  revalidatePath("/kk/shop");
  revalidatePath(`/ru/shop/${id}`);
  revalidatePath(`/kk/shop/${id}`);
  revalidatePath("/sitemap.xml");
}

export async function PUT(request: NextRequest, { params }: Params) {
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

  const { id } = await params;
  const ifUpdatedAt =
    typeof body.ifUpdatedAt === "string" ? body.ifUpdatedAt : undefined;
  const patch: Record<string, unknown> = {};

  if (body.title !== undefined) patch.title = String(body.title).trim();
  if (body.description !== undefined)
    patch.description = String(body.description).trim();
  if (body.price !== undefined) patch.price = Number(body.price);
  if (body.currency !== undefined) {
    const currency = parseSupportedCurrency(body.currency);
    if (!currency) {
      return NextResponse.json({ error: "invalid_currency" }, { status: 400 });
    }
    patch.currency = currency;
  }
  if (body.image !== undefined) {
    const safeImage = validateProductImageUrl(body.image);
    if (safeImage === null) {
      return NextResponse.json(
        { error: "invalid_image_url" },
        { status: 400 }
      );
    }
    patch.image = safeImage;
  }
  if (body.cover !== undefined) patch.cover = String(body.cover).trim();
  if (body.format !== undefined) patch.format = String(body.format).trim();
  if (body.duration !== undefined)
    patch.duration = String(body.duration).trim();
  if (body.includes !== undefined) {
    patch.includes = normalizeIncludes(
      typeof body.includes === "string"
        ? body.includes.split("\n")
        : body.includes
    );
  }
  if (body.type !== undefined)
    patch.type = body.type === "product" ? "product" : "service";
  if (body.active !== undefined) patch.active = Boolean(body.active);

  if (
    patch.price !== undefined &&
    (!Number.isFinite(patch.price as number) || (patch.price as number) < 0)
  ) {
    return NextResponse.json({ error: "invalid_price" }, { status: 400 });
  }

  try {
    const product = await updateProduct(id, patch, { ifUpdatedAt });
    if (!product) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    revalidateCatalogPages(id);
    return NextResponse.json(product);
  } catch (error) {
    if (error instanceof Error && error.message === "conflict") {
      return NextResponse.json({ error: "conflict" }, { status: 409 });
    }
    if (
      error instanceof Error &&
      (error.message === "invalid_fields" ||
        error.message === "invalid_price" ||
        error.message === "invalid_image_url")
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[api/products/[id]]", error);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const limited = enforceRateLimit(request, "admin-products-write", 60, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const { id } = await params;
  const deleted = await deleteProduct(id);
  if (!deleted) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  revalidateCatalogPages(id);
  return NextResponse.json({ ok: true });
}
