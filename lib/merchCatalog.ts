// The five Merch Booth products, mapped to real Printful catalog items.
//
// Variant ids and base costs were read from Printful's public catalog API
// (https://api.printful.com/products/<id>) on 2026-10-01. Costs are what
// Printful charges Fyby for the blank plus printing, before shipping. If
// Printful changes a price, update it here: the artist's payout is computed
// from these numbers.
//
// Shipping is Printful's US standard rate for each product type (first item,
// then each additional item), as published in August 2026. Printful charges
// one flat US rate per product type, not by state, so these are exact for
// every US address. The fan pays it at checkout.

export type MerchProductKey = "tee" | "hoodie" | "hat" | "tote" | "mug";

export type MerchVariant = {
  // Printful catalog variant id, sent as items[].variant_id on the order.
  id: number;
  size: string;
  costCents: number;
};

export type MerchCatalogItem = {
  key: MerchProductKey;
  label: string;
  printfulProductId: number;
  printfulName: string;
  // Printful file placement the artist's design goes on.
  fileType: string;
  // Recommended print file, shown to the artist when they upload.
  designTip: string;
  shipping: { firstCents: number; additionalCents: number };
  colors: Record<string, MerchVariant[]>;
  // Hex swatch per color, for the customer's color picker.
  colorHex: Record<string, string>;
};

// Every color a product offers, in display order (keys of its `colors` map).
export function colorsFor(key: MerchProductKey): string[] {
  return Object.keys(MERCH_CATALOG[key].colors);
}

export function colorHex(key: MerchProductKey, color: string): string {
  return MERCH_CATALOG[key].colorHex[color] ?? "#888888";
}

export const MERCH_CATALOG: Record<MerchProductKey, MerchCatalogItem> = {
  tee: {
    key: "tee",
    shipping: { firstCents: 399, additionalCents: 190 },
    label: "T-Shirt",
    printfulProductId: 71,
    printfulName: "Unisex Staple T-Shirt | Bella + Canvas 3001",
    fileType: "front",
    designTip: "PNG with a transparent background, at least 4500 × 5400 px.",
    // Curated colors (variant ids + costs from Printful's catalog API, product 71).
    colorHex: {
      Black: "#0c0c0c",
      Ash: "#f0f1ea",
      "Athletic Heather": "#cececc",
      Forest: "#223e25",
      Cardinal: "#890c1e",
      "Baby Blue": "#c7d7ef",
      Gold: "#ff9e00",
      Berry: "#c02773",
    },
    colors: {
      Black: [
        { id: 4016, size: "S", costCents: 1225 },
        { id: 4017, size: "M", costCents: 1225 },
        { id: 4018, size: "L", costCents: 1225 },
        { id: 4019, size: "XL", costCents: 1225 },
        { id: 4020, size: "2XL", costCents: 1375 },
        { id: 5295, size: "3XL", costCents: 1525 },
      ],
      Ash: [
        { id: 4026, size: "S", costCents: 1225 },
        { id: 4027, size: "M", costCents: 1225 },
        { id: 4028, size: "L", costCents: 1225 },
        { id: 4029, size: "XL", costCents: 1225 },
        { id: 4030, size: "2XL", costCents: 1375 },
        { id: 8447, size: "3XL", costCents: 1592 },
      ],
      "Athletic Heather": [
        { id: 6948, size: "S", costCents: 1225 },
        { id: 6949, size: "M", costCents: 1225 },
        { id: 6950, size: "L", costCents: 1225 },
        { id: 6951, size: "XL", costCents: 1225 },
        { id: 6952, size: "2XL", costCents: 1375 },
        { id: 6953, size: "3XL", costCents: 1525 },
      ],
      Forest: [
        { id: 8451, size: "S", costCents: 1225 },
        { id: 8452, size: "M", costCents: 1225 },
        { id: 8453, size: "L", costCents: 1225 },
        { id: 8454, size: "XL", costCents: 1225 },
        { id: 8455, size: "2XL", costCents: 1375 },
        { id: 8456, size: "3XL", costCents: 1592 },
      ],
      Cardinal: [
        { id: 4061, size: "S", costCents: 1192 },
        { id: 4062, size: "M", costCents: 1192 },
        { id: 4063, size: "L", costCents: 1192 },
        { id: 4064, size: "XL", costCents: 1192 },
        { id: 4065, size: "2XL", costCents: 1392 },
      ],
      "Baby Blue": [
        { id: 4036, size: "S", costCents: 1192 },
        { id: 4037, size: "M", costCents: 1192 },
        { id: 4038, size: "L", costCents: 1192 },
        { id: 4039, size: "XL", costCents: 1192 },
        { id: 4040, size: "2XL", costCents: 1392 },
        { id: 8449, size: "3XL", costCents: 1592 },
      ],
      Gold: [
        { id: 4081, size: "S", costCents: 1225 },
        { id: 4082, size: "M", costCents: 1225 },
        { id: 4083, size: "L", costCents: 1225 },
        { id: 4084, size: "XL", costCents: 1225 },
        { id: 4085, size: "2XL", costCents: 1375 },
        { id: 5299, size: "3XL", costCents: 1592 },
      ],
      Berry: [
        { id: 4041, size: "S", costCents: 1225 },
        { id: 4042, size: "M", costCents: 1225 },
        { id: 4043, size: "L", costCents: 1225 },
        { id: 4044, size: "XL", costCents: 1225 },
        { id: 4045, size: "2XL", costCents: 1375 },
        { id: 5298, size: "3XL", costCents: 1592 },
      ],
    },
  },
  hoodie: {
    key: "hoodie",
    shipping: { firstCents: 719, additionalCents: 180 },
    label: "Hoodie",
    printfulProductId: 146,
    printfulName: "Unisex Heavy Blend Hoodie | Gildan 18500",
    fileType: "front",
    designTip: "PNG with a transparent background, at least 3600 × 3600 px.",
    // Curated colors (variant ids + costs from Printful's catalog API, product 146).
    colorHex: {
      Black: "#0b0b0b",
      Navy: "#131928",
      Ash: "#dedede",
      "Forest Green": "#222e1f",
      "Military Green": "#7e8560",
      Maroon: "#47171c",
      "Carolina Blue": "#8db7f6",
    },
    colors: {
      Black: [
        { id: 5530, size: "S", costCents: 2263 },
        { id: 5531, size: "M", costCents: 2263 },
        { id: 5532, size: "L", costCents: 2263 },
        { id: 5533, size: "XL", costCents: 2263 },
        { id: 5534, size: "2XL", costCents: 2463 },
        { id: 5535, size: "3XL", costCents: 2663 },
      ],
      Navy: [
        { id: 5594, size: "S", costCents: 2263 },
        { id: 5595, size: "M", costCents: 2263 },
        { id: 5596, size: "L", costCents: 2263 },
        { id: 5597, size: "XL", costCents: 2263 },
        { id: 5598, size: "2XL", costCents: 2463 },
        { id: 5599, size: "3XL", costCents: 2663 },
      ],
      Ash: [
        { id: 20544, size: "S", costCents: 2263 },
        { id: 20547, size: "M", costCents: 2263 },
        { id: 20550, size: "L", costCents: 2263 },
        { id: 20553, size: "XL", costCents: 2263 },
        { id: 20556, size: "2XL", costCents: 2463 },
        { id: 20559, size: "3XL", costCents: 2663 },
      ],
      "Forest Green": [
        { id: 20570, size: "S", costCents: 2263 },
        { id: 20571, size: "M", costCents: 2263 },
        { id: 20572, size: "L", costCents: 2263 },
        { id: 20573, size: "XL", costCents: 2263 },
        { id: 20574, size: "2XL", costCents: 2463 },
        { id: 20575, size: "3XL", costCents: 2663 },
      ],
      "Military Green": [
        { id: 12989, size: "S", costCents: 2263 },
        { id: 12990, size: "M", costCents: 2263 },
        { id: 12991, size: "L", costCents: 2263 },
        { id: 12992, size: "XL", costCents: 2263 },
        { id: 12993, size: "2XL", costCents: 2463 },
        { id: 12994, size: "3XL", costCents: 2663 },
      ],
      Maroon: [
        { id: 5586, size: "S", costCents: 2263 },
        { id: 5587, size: "M", costCents: 2263 },
        { id: 5588, size: "L", costCents: 2263 },
        { id: 5589, size: "XL", costCents: 2263 },
        { id: 5590, size: "2XL", costCents: 2463 },
        { id: 5591, size: "3XL", costCents: 2663 },
      ],
      "Carolina Blue": [
        { id: 21635, size: "S", costCents: 2263 },
        { id: 21636, size: "M", costCents: 2263 },
        { id: 21637, size: "L", costCents: 2263 },
        { id: 21638, size: "XL", costCents: 2263 },
        { id: 21639, size: "2XL", costCents: 2463 },
        { id: 21640, size: "3XL", costCents: 2663 },
      ],
    },
  },
  hat: {
    key: "hat",
    shipping: { firstCents: 449, additionalCents: 200 },
    label: "Dad Hat",
    printfulProductId: 206,
    printfulName: "Classic Dad Hat | Yupoong 6245CM",
    // Printed on the front panel (Printful's "front_dtf_hat" placement)
    // rather than embroidered, so full-color designs work and no thread
    // colors have to be picked per order.
    fileType: "front_dtf_hat",
    designTip: "Logo-style PNG with a transparent background, wider than tall.",
    colorHex: { Black: "#0c0c0c", White: "#ffffff" },
    colors: {
      Black: [{ id: 7854, size: "One size", costCents: 1494 }],
      White: [{ id: 7853, size: "One size", costCents: 1494 }],
    },
  },
  tote: {
    key: "tote",
    shipping: { firstCents: 449, additionalCents: 200 },
    label: "Tote Bag",
    printfulProductId: 367,
    printfulName: "Eco Tote Bag | Econscious EC8000",
    fileType: "front",
    designTip: "PNG with a transparent background, at least 3000 × 3000 px.",
    colorHex: { Black: "#0c0c0c", Oyster: "#d9cfbd" },
    colors: {
      Black: [{ id: 10457, size: "One size", costCents: 1587 }],
      Oyster: [{ id: 10458, size: "One size", costCents: 1587 }],
    },
  },
  mug: {
    key: "mug",
    shipping: { firstCents: 469, additionalCents: 255 },
    label: "Mug",
    printfulProductId: 19,
    printfulName: "White Glossy Mug",
    fileType: "default",
    designTip: "PNG at least 2700 × 1050 px; wraps around the mug.",
    colorHex: { White: "#ffffff" },
    colors: {
      White: [
        { id: 1320, size: "11 oz", costCents: 607 },
        { id: 4830, size: "15 oz", costCents: 811 },
      ],
    },
  },
};

export const MERCH_PRODUCT_KEYS = Object.keys(MERCH_CATALOG) as MerchProductKey[];

export function isMerchProductKey(value: unknown): value is MerchProductKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(MERCH_CATALOG, value);
}

export function variantsFor(key: MerchProductKey, color: string): MerchVariant[] {
  return MERCH_CATALOG[key].colors[color] ?? [];
}

export function findVariant(key: MerchProductKey, color: string, variantId: number): MerchVariant | null {
  return variantsFor(key, color).find((v) => v.id === variantId) ?? null;
}

// The cheapest variant of a product/color: the "base size" the artist's
// price is set against.
export function baseCostCents(key: MerchProductKey, color: string): number {
  const costs = variantsFor(key, color).map((v) => v.costCents);
  return costs.length ? Math.min(...costs) : 0;
}

// What a fan pays for one unit of a variant: the artist's base price plus
// Printful's own upcharge for that size, so profit is the same on every size.
export function variantPriceCents(basePriceCents: number, key: MerchProductKey, color: string, variant: MerchVariant): number {
  return basePriceCents + (variant.costCents - baseCostCents(key, color));
}

// What the fan pays to ship `quantity` of one product to a US address.
export function shippingCents(key: MerchProductKey, quantity: number): number {
  const { firstCents, additionalCents } = MERCH_CATALOG[key].shipping;
  return firstCents + additionalCents * Math.max(0, quantity - 1);
}
