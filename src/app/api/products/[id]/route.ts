import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { parseSupportedCurrency } from "@/lib/currency";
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
  return runApiRoute(
    request,
    {
      routeName: "api/products/[id]:PUT",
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
      const { id } = await params;
      const ifUpdatedAt =
        typeof data.ifUpdatedAt === "string" ? data.ifUpdatedAt : undefined;
      const patch: Record<string, unknown> = {};

      if (data.title !== undefined) patch.title = String(data.title).trim();
      if (data.description !== undefined)
        patch.description = String(data.description).trim();
      if (data.price !== undefined) patch.price = Number(data.price);
      if (data.currency !== undefined) {
        const currency = parseSupportedCurrency(data.currency);
        if (!currency) {
          throw new ApiError("invalid_currency", 400, "Недопустимая валюта.", {
            fieldErrors: { currency: "Выберите поддерживаемую валюту." },
          });
        }
        patch.currency = currency;
      }
      if (data.image !== undefined) {
        const safeImage = validateProductImageUrl(data.image);
        if (safeImage === null) {
          throw new ApiError(
            "invalid_image_url",
            400,
            "URL изображения должен быть пустым, начинаться с https:// или быть локальным путём вида /images/...",
            { fieldErrors: { image: "Некорректный URL изображения." } }
          );
        }
        patch.image = safeImage;
      }
      if (data.cover !== undefined) patch.cover = String(data.cover).trim();
      if (data.format !== undefined) patch.format = String(data.format).trim();
      if (data.duration !== undefined)
        patch.duration = String(data.duration).trim();
      if (data.includes !== undefined) {
        patch.includes = normalizeIncludes(
          typeof data.includes === "string"
            ? data.includes.split("\n")
            : data.includes
        );
      }
      if (data.type !== undefined)
        patch.type = data.type === "product" ? "product" : "service";
      if (data.active !== undefined) patch.active = Boolean(data.active);

      if (
        patch.price !== undefined &&
        (!Number.isFinite(patch.price as number) ||
          (patch.price as number) < 0)
      ) {
        throw new ApiError("invalid_price", 400, "Некорректная цена товара.", {
          fieldErrors: { price: "Укажите неотрицательную цену." },
        });
      }

      try {
        const product = await updateProduct(id, patch, { ifUpdatedAt });
        if (!product) {
          throw new ApiError("not_found", 404, "Товар не найден.");
        }
        revalidateCatalogPages(id);
        return apiJsonOk(product, 200, { requestId });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Error && error.message === "conflict") {
          throw new ApiError(
            "conflict",
            409,
            "Товар был изменён другим сотрудником. Обновите список и откройте карточку заново."
          );
        }
        if (
          error instanceof Error &&
          (error.message === "invalid_fields" ||
            error.message === "invalid_price" ||
            error.message === "invalid_image_url")
        ) {
          throw new ApiError(
            error.message,
            400,
            "Проверьте корректность полей товара."
          );
        }
        throw error;
      }
    }
  );
}

export async function DELETE(request: NextRequest, { params }: Params) {
  return runApiRoute(
    request,
    {
      routeName: "api/products/[id]:DELETE",
      rateLimit: {
        prefix: "admin-products-write",
        limit: 60,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
    },
    async ({ requestId }) => {
      const { id } = await params;
      const deleted = await deleteProduct(id);
      if (!deleted) {
        throw new ApiError("not_found", 404, "Товар не найден.");
      }
      revalidateCatalogPages(id);
      return apiJsonOk({ ok: true }, 200, { requestId });
    }
  );
}
