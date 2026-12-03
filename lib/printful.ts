// Minimal Printful API v1 client: create an order, cancel one. Plain fetch,
// no SDK (same reason as lib/email.ts: no package installs from here).
//
// PRINTFUL_API_KEY: a private token from Printful (Settings > API). When it
// isn't set, nothing is sent and callers get { mode: "test" } back, so the
// rest of the merch flow (checkout, order record, artist payout) can be run
// end to end in Stripe test mode before a Printful account exists.
//
// PRINTFUL_AUTO_CONFIRM: "true" sends orders straight to production. Left
// unset, orders arrive in Printful as drafts so the first ones can be
// checked and confirmed by hand in the Printful dashboard.

const PRINTFUL_API = "https://api.printful.com";

export type PrintfulRecipient = {
  name: string;
  address1: string;
  address2?: string | null;
  city: string;
  state_code?: string | null;
  country_code: string;
  zip: string;
  email?: string | null;
  phone?: string | null;
};

export type PrintfulOrderInput = {
  // Our merch_orders.id without dashes: exactly 32 characters, Printful's limit.
  externalId: string;
  recipient: PrintfulRecipient;
  variantId: number;
  quantity: number;
  fileType: string;
  fileUrl: string;
  retailPriceCents: number;
};

export type PrintfulResult =
  | { mode: "test" }
  | { mode: "live"; orderId: string }
  | { mode: "error"; message: string };

export function printfulConfigured(): boolean {
  return Boolean(process.env.PRINTFUL_API_KEY);
}

export function externalIdFor(orderId: string): string {
  return orderId.replace(/-/g, "").slice(0, 32);
}

export async function createPrintfulOrder(input: PrintfulOrderInput): Promise<PrintfulResult> {
  const apiKey = process.env.PRINTFUL_API_KEY;
  if (!apiKey) return { mode: "test" };

  const confirm = process.env.PRINTFUL_AUTO_CONFIRM === "true";

  try {
    const res = await fetch(`${PRINTFUL_API}/orders?confirm=${confirm ? "true" : "false"}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        external_id: input.externalId,
        shipping: "STANDARD",
        recipient: input.recipient,
        items: [
          {
            variant_id: input.variantId,
            quantity: input.quantity,
            retail_price: (input.retailPriceCents / 100).toFixed(2),
            files: [{ type: input.fileType, url: input.fileUrl }],
          },
        ],
      }),
    });

    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      return { mode: "error", message: json?.error?.message ?? json?.result ?? `HTTP ${res.status}` };
    }
    return { mode: "live", orderId: String(json?.result?.id ?? "") };
  } catch (err: any) {
    return { mode: "error", message: err?.message ?? "Network error" };
  }
}

// --- Mockup Generator ------------------------------------------------------
// Turns a flat design file into a photorealistic photo of it on the real
// product. Async on Printful's side: create a task, then poll until it's
// done. The returned mockup_url is TEMPORARY (Printful's CDN expires it), so
// callers must re-host it — see lib/mockups.ts.
export type PrintfulMockupResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

// Printful's mockup generator needs a print-area position for the file, or it
// rejects the task with "Position field is missing". Look up the product's
// printfile dimensions for this variant + placement and fill the print area.
async function printfilePosition(
  apiKey: string,
  productId: number,
  variantId: number,
  placement: string
): Promise<{ area_width: number; area_height: number; width: number; height: number; top: number; left: number } | null> {
  try {
    const res = await fetch(`${PRINTFUL_API}/mockup-generator/printfiles/${productId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) return null;
    const result = json?.result;
    if (!result) return null;
    const vp = (result.variant_printfiles ?? []).find((v: any) => Number(v.variant_id) === variantId);
    const printfileId = vp?.placements?.[placement];
    if (printfileId == null) return null;
    const pf = (result.printfiles ?? []).find((p: any) => p.printfile_id === printfileId);
    if (!pf?.width || !pf?.height) return null;
    return { area_width: pf.width, area_height: pf.height, width: pf.width, height: pf.height, top: 0, left: 0 };
  } catch {
    return null;
  }
}

export async function generatePrintfulMockup(input: {
  productId: number;
  variantId: number;
  placement: string;
  imageUrl: string;
}): Promise<PrintfulMockupResult> {
  const apiKey = process.env.PRINTFUL_API_KEY;
  if (!apiKey) return { ok: false, error: "PRINTFUL_API_KEY is not set" };

  try {
    const position = await printfilePosition(apiKey, input.productId, input.variantId, input.placement);
    const file: Record<string, unknown> = { placement: input.placement, image_url: input.imageUrl };
    if (position) file.position = position;

    const createRes = await fetch(`${PRINTFUL_API}/mockup-generator/create-task/${input.productId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        variant_ids: [input.variantId],
        format: "jpg",
        files: [file],
      }),
      cache: "no-store",
    });
    const createJson: any = await createRes.json().catch(() => null);
    if (!createRes.ok) {
      return { ok: false, error: createJson?.error?.message ?? createJson?.result ?? `HTTP ${createRes.status}` };
    }
    const taskKey: string | undefined = createJson?.result?.task_key;
    if (!taskKey) return { ok: false, error: "Printful returned no task key" };

    // Poll ~2s apart for up to ~26s. Mockups usually finish in 5–20s.
    for (let i = 0; i < 13; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const taskRes = await fetch(`${PRINTFUL_API}/mockup-generator/task?task_key=${encodeURIComponent(taskKey)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        cache: "no-store",
      });
      const taskJson: any = await taskRes.json().catch(() => null);
      const status: string | undefined = taskJson?.result?.status;
      if (status === "completed") {
        const url: string | undefined = taskJson?.result?.mockups?.[0]?.mockup_url;
        return url ? { ok: true, url } : { ok: false, error: "No mockup in completed task" };
      }
      if (status === "failed") return { ok: false, error: "Printful could not render this design" };
    }
    return { ok: false, error: "Timed out waiting for the mockup" };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? "Network error" };
  }
}

// Cancels an order that hasn't gone to production yet (a refunded sale).
// Printful refuses once printing has started; that's logged, not thrown.
export async function cancelPrintfulOrder(externalId: string): Promise<boolean> {
  const apiKey = process.env.PRINTFUL_API_KEY;
  if (!apiKey) return false;

  try {
    const res = await fetch(`${PRINTFUL_API}/orders/@${externalId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      console.error(`Printful refused to cancel order @${externalId} (HTTP ${res.status}) — it may already be printing.`);
    }
    return res.ok;
  } catch (err: any) {
    console.error(`Could not reach Printful to cancel order @${externalId}:`, err?.message);
    return false;
  }
}

// --- Webhook registration (admin dashboard, one-time) ----------------------
// Printful has no dashboard screen for API-store webhooks, so the back office
// registers it through the API (app/actions/admin.ts registerPrintfulWebhook).
// Printful keeps ONE webhook URL per store; registering again replaces it.

export const PRINTFUL_WEBHOOK_EVENTS = ["package_shipped", "order_failed", "order_canceled"];

export function printfulWebhookUrl(): string | null {
  const secret = process.env.PRINTFUL_WEBHOOK_SECRET;
  if (!secret) return null;
  return `https://www.getfyby.com/api/webhooks/printful?secret=${encodeURIComponent(secret)}`;
}

export type PrintfulWebhookStatus =
  | { state: "not_configured"; reason: string }
  | { state: "missing" }
  | { state: "ok"; types: string[]; missingTypes: string[] }
  | { state: "other_url"; types: string[] }
  | { state: "error"; message: string };

// What Printful currently has on file. Never returns the URL itself (it
// contains the secret) -- only whether it's ours.
export async function getPrintfulWebhookStatus(): Promise<PrintfulWebhookStatus> {
  const apiKey = process.env.PRINTFUL_API_KEY;
  const expected = printfulWebhookUrl();
  if (!apiKey) return { state: "not_configured", reason: "PRINTFUL_API_KEY is not set" };
  if (!expected) return { state: "not_configured", reason: "PRINTFUL_WEBHOOK_SECRET is not set" };
  try {
    const res = await fetch(`${PRINTFUL_API}/webhooks`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) return { state: "error", message: json?.error?.message ?? json?.result ?? `HTTP ${res.status}` };
    const url: string | null = json?.result?.url ?? null;
    const types: string[] = json?.result?.types ?? [];
    if (!url) return { state: "missing" };
    if (url !== expected) return { state: "other_url", types };
    return { state: "ok", types, missingTypes: PRINTFUL_WEBHOOK_EVENTS.filter((t) => !types.includes(t)) };
  } catch (err: any) {
    return { state: "error", message: err?.message ?? "Network error" };
  }
}

export async function registerPrintfulWebhook(): Promise<{ ok: true; types: string[] } | { ok: false; error: string }> {
  const apiKey = process.env.PRINTFUL_API_KEY;
  const url = printfulWebhookUrl();
  if (!apiKey) return { ok: false, error: "PRINTFUL_API_KEY is not set" };
  if (!url) return { ok: false, error: "PRINTFUL_WEBHOOK_SECRET is not set" };
  try {
    const res = await fetch(`${PRINTFUL_API}/webhooks`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url, types: PRINTFUL_WEBHOOK_EVENTS }),
      cache: "no-store",
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: json?.error?.message ?? json?.result ?? `HTTP ${res.status}` };
    return { ok: true, types: json?.result?.types ?? PRINTFUL_WEBHOOK_EVENTS };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? "Network error" };
  }
}
