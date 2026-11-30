"use client";

import { useState } from "react";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import type { Product } from "@/lib/product-utils";

type Props = {
  product: Product;
  label: string;
  addedLabel: string;
  className?: string;
};

export function AddToCartButton({ product, label, addedLabel, className }: Props) {
  const { addItem } = useCart();
  const [added, setAdded] = useState(false);

  return (
    <Button
      type="button"
      fullWidth
      className={className}
      onClick={() => {
        if (!addItem(product)) return;
        setAdded(true);
        window.setTimeout(() => setAdded(false), 1200);
      }}
    >
      {added ? addedLabel : label}
    </Button>
  );
}
