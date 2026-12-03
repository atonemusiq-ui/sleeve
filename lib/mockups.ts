import { MERCH_CATALOG, type MerchProductKey, variantsFor } from "@/lib/merchCatalog";
import { generatePrintfulMockup } from "@/lib/printful";

// Printful's mockup generator uses placement names that mostly match our
// order file types, except the mug ("default"). A wrong placement just makes
// the task fail and the caller falls back to the SVG, so this stays simple.
function mockupPlacement(key: MerchProductKey): string {
  return key === "mug" ? "default" : "front";
}

// Generates a photorealistic mockup for a design and RE-HOSTS it in the
// public merch-mockups bucket, because Printful's own mockup URL expires
// after a few days. Returns the permanent public URL, or null if anything
// failed (callers fall back to the drawn SVG preview). Best-effort: never
// throws, so a failed mockup can't break product creation or a page render.
export async function buildAndStoreMockup(opts: {
  admin: any; // service-role Supabase client
  productKey: MerchProductKey;
  color: string;
  designUrl: string;
  storageKey: string; // path within the bucket, without extension
  bucket?: string; // defaults to merch-mockups; vendor POD uses vendor-images
}): Promise<string | null> {
  const { admin, productKey, color, designUrl, storageKey, bucket = "merch-mockups" } = opts;
  const item = MERCH_CATALOG[productKey];
  if (!item) return null;
  const variant = variantsFor(productKey, color)[0];
  if (!variant) return null;

  const gen = await generatePrintfulMockup({
    productId: item.printfulProductId,
    variantId: variant.id,
    placement: mockupPlacement(productKey),
    imageUrl: designUrl,
  });
  if (!gen.ok) {
    console.error(`Mockup generation failed for ${productKey}/${color}:`, gen.error);
    return null;
  }

  try {
    const res = await fetch(gen.url, { cache: "no-store" });
    if (!res.ok) {
      console.error(`Could not download Printful mockup (HTTP ${res.status})`);
      return null;
    }
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    const ext = contentType.includes("png") ? "png" : "jpg";
    const bytes = new Uint8Array(await res.arrayBuffer());
    const path = `${storageKey}.${ext}`;
    const { error } = await admin.storage.from(bucket).upload(path, bytes, {
      contentType,
      upsert: true,
    });
    if (error) {
      console.error("Failed to store mockup:", error.message);
      return null;
    }
    return admin.storage.from(bucket).getPublicUrl(path).data.publicUrl;
  } catch (err: any) {
    console.error("Failed to re-host mockup:", err?.message);
    return null;
  }
}
