import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest } from "next/server";
import { ApiError, type ApiFieldErrors } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { parseSupportedCurrency } from "@/lib/currency";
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
  return runApiRoute(
    request,
    {
      routeName: "api/products:GET",
      ...(all
        ? {
            rateLimit: {
              prefix: "admin-products-read",
              limit: 120,
              windowMs: 60_000,
            },
            requireAdmin: true,
          }
        : {}),
    },
    async ({ requestId }) => {
      if (all) {
        return apiJsonOk(await getProducts(), 200, { requestId });
      }
      // Read live catalog directly from SQLite WAL so CartProvider & CheckoutModal always see
      // immediate price/availability truth across all workers without cache lag.
      const active = (await getProducts()).filter((p) => p.active);
      return apiJsonOk(active, 200, { requestId });
    }
  );
}

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/products:POST",
      rateLimit: {
        prefix: "admin-products-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
      body: { maxBytes: 65_536, requireObject: true },
    },
    async ({ body, requestId }) => {
      const data = body as Record<string, unknown>;
      const title = String(data.title || "").trim();
      const description = String(data.description || "").trim();
      const price = Number(data.price);
      const currency =
        data.currency === undefined || data.currency === ""
          ? "₸"
          : parseSupportedCurrency(data.currency);
      if (!currency) {
        throw new ApiError("invalid_currency", 400, "Недопустимая валюта товара.", {
          fieldErrors: { currency: "Выберите поддерживаемую валюту (₸, $, ₽)." },
        });
      }

      const type = data.type === "product" ? "product" : "service";
      const rawImage = data.image === undefined ? "" : data.image;
      const image = validateProductImageUrl(rawImage);
      if (image === null) {
        throw new ApiError(
          "invalid_image_url",
          400,
          "URL изображения должен быть пустым, начинаться с https:// или быть локальным путём вида /images/...",
          {
            fieldErrors: {
              image:
                "Укажите локальный путь /images/... или корректный HTTPS-адрес.",
            },
          }
        );
      }

      const fieldErrors: ApiFieldErrors = {};
      if (!title) fieldErrors.title = "Укажите название.";
      if (!description) fieldErrors.description = "Укажите описание.";
      if (!Number.isFinite(price) || price < 0) {
        fieldErrors.price = "Укажите корректную неотрицательную цену.";
      }
      if (Object.keys(fieldErrors).length > 0) {
        throw new ApiError(
          "invalid_fields",
          400,
          "Проверьте обязательные поля товара.",
          { fieldErrors }
        );
      }

      const cover = String(data.cover || "").trim();
      const format = String(data.format || "").trim();
      const duration = String(data.duration || "").trim();
      const includes = normalizeIncludes(
        typeof data.includes === "string"
          ? data.includes.split("\n")
          : data.includes
      );
      const active = data.active !== false;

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
      return apiJsonOk(product, 201, { requestId });
    }
  );
}
