import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { transferArtistPayout } from "@/lib/stripe/payouts";
import { stripe } from "@/lib/stripe/server";

// Money Fyby collected but hasn't passed on yet.
//
// Every sale webhook (song, album, gift, license, merch, Super Fan, vendor
// order) records the sale first and then tries to transfer the seller's
// share. If the seller has no connected Stripe account yet -- or the transfer
// errors -- the row is left with no stripe_transfer_id. Those rows ARE the
// list of what's owed; this file finds them and pays them once the seller
// can receive money.
//
// Safe to run any number of times: each transfer carries a per-sale Stripe
// idempotency key, and a row is only picked up while it has no transfer id.
// Refunded / disputed / voided sales are never paid.

export type OwedItem = {
  kind: "song" | "album" | "gift" | "license" | "merch" | "superfan";
  ids: string[]; // rows settled together (an album = one row per track)
  paymentIntentId: string;
  amountCents: number;
  createdAt: string;
};

type Db = ReturnType<typeof createServiceRoleClient>;

// Stored in purchases.stripe_transfer_id for sales charged under a Stripe
// account Fyby no longer uses (before the Nov 2026 account switch). Not a
// real transfer id -- refund handling skips anything not starting "tr_".
export const UNPAYABLE_OLD_ACCOUNT = "unpayable_old_stripe_account";

function isFromOldStripeAccount(err: any) {
  return err?.code === "resource_missing" && /payment_intent/i.test(`${err?.param ?? ""} ${err?.message ?? ""}`);
}

// Contributor shares already sent straight to producers/writers come out of
// the artist's amount (same rule as the sale webhook).
async function divertedFor(db: Db, column: "purchase_id" | "license_purchase_id", ids: string[]) {
  const map = new Map<string, number>();
  if (ids.length === 0) return map;
  const { data } = await db
    .from("contributor_payouts")
    .select(`${column}, amount_owed_cents, status`)
    .in(column, ids)
    .eq("status", "paid");
  for (const r of (data ?? []) as any[]) {
    map.set(r[column], (map.get(r[column]) ?? 0) + Number(r.amount_owed_cents ?? 0));
  }
  return map;
}

export async function owedToArtist(artistId: string): Promise<OwedItem[]> {
  const db = createServiceRoleClient();
  const items: OwedItem[] = [];

  // Songs and albums (purchases rows). Album purchases are one row per
  // track sharing a payment intent, paid as one transfer.
  const { data: tracks } = await db.from("tracks").select("id").eq("artist_id", artistId);
  const trackIds = (tracks ?? []).map((t: any) => t.id);
  if (trackIds.length > 0) {
    const { data: rows } = await db
      .from("purchases")
      .select("id, album_id, artist_payout_cents, stripe_payment_intent_id, created_at")
      .in("track_id", trackIds)
      .eq("status", "complete")
      .is("stripe_transfer_id", null)
      .not("stripe_payment_intent_id", "is", null)
      .gt("artist_payout_cents", 0);
    const diverted = await divertedFor(db, "purchase_id", (rows ?? []).map((r: any) => r.id));
    const albums = new Map<string, OwedItem>();
    for (const r of (rows ?? []) as any[]) {
      const net = Number(r.artist_payout_cents) - (diverted.get(r.id) ?? 0);
      if (!r.album_id) {
        if (net > 0) {
          items.push({ kind: "song", ids: [r.id], paymentIntentId: r.stripe_payment_intent_id, amountCents: net, createdAt: r.created_at });
        }
        continue;
      }
      const a: OwedItem = albums.get(r.stripe_payment_intent_id) ?? {
        kind: "album",
        ids: [] as string[],
        paymentIntentId: r.stripe_payment_intent_id,
        amountCents: 0,
        createdAt: r.created_at,
      };
      a.ids.push(r.id);
      a.amountCents += Math.max(net, 0);
      albums.set(r.stripe_payment_intent_id, a);
    }
    for (const a of albums.values()) if (a.amountCents > 0) items.push(a);
  }

  const { data: gifts } = await db
    .from("gifts")
    .select("id, artist_payout_cents, stripe_payment_intent_id, created_at")
    .eq("artist_id", artistId)
    .is("stripe_transfer_id", null)
    .is("refunded_at", null)
    .not("stripe_payment_intent_id", "is", null)
    .gt("artist_payout_cents", 0);
  for (const g of (gifts ?? []) as any[]) {
    items.push({ kind: "gift", ids: [g.id], paymentIntentId: g.stripe_payment_intent_id, amountCents: Number(g.artist_payout_cents), createdAt: g.created_at });
  }

  const { data: licenses } = await db
    .from("license_purchases")
    .select("id, artist_payout_cents, artist_net_payout_cents, stripe_payment_intent_id, created_at")
    .eq("artist_id", artistId)
    .eq("status", "complete")
    .is("stripe_transfer_id", null)
    .not("stripe_payment_intent_id", "is", null);
  const licDiverted = await divertedFor(db, "license_purchase_id", (licenses ?? []).map((l: any) => l.id));
  for (const l of (licenses ?? []) as any[]) {
    const net = Number(l.artist_net_payout_cents ?? Number(l.artist_payout_cents) - (licDiverted.get(l.id) ?? 0));
    if (net > 0) items.push({ kind: "license", ids: [l.id], paymentIntentId: l.stripe_payment_intent_id, amountCents: net, createdAt: l.created_at });
  }

  // Merch: only orders that actually went to the printer (or test mode) --
  // print_failed / refunded / disputed orders are never paid out.
  const { data: merch } = await db
    .from("merch_orders")
    .select("id, artist_payout_cents, stripe_payment_intent_id, created_at")
    .eq("artist_id", artistId)
    .in("status", ["paid", "sent_to_printer", "test_mode", "shipped"])
    .is("stripe_transfer_id", null)
    .not("stripe_payment_intent_id", "is", null)
    .gt("artist_payout_cents", 0);
  for (const m of (merch ?? []) as any[]) {
    items.push({ kind: "merch", ids: [m.id], paymentIntentId: m.stripe_payment_intent_id, amountCents: Number(m.artist_payout_cents), createdAt: m.created_at });
  }

  const { data: subs } = await db
    .from("subscription_payouts")
    .select("id, artist_payout_cents, stripe_payment_intent_id, created_at")
    .eq("artist_id", artistId)
    .in("status", ["unpaid", "failed"])
    .is("stripe_transfer_id", null)
    .not("stripe_payment_intent_id", "is", null)
    .gt("artist_payout_cents", 0);
  for (const s of (subs ?? []) as any[]) {
    items.push({ kind: "superfan", ids: [s.id], paymentIntentId: s.stripe_payment_intent_id, amountCents: Number(s.artist_payout_cents), createdAt: s.created_at });
  }

  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function totalCents(items: { amountCents: number }[]) {
  return items.reduce((s, i) => s + i.amountCents, 0);
}

// Pays everything owed to one artist. Returns what was paid and what failed
// (failed items stay owed and are retried next time).
export async function settleOwedToArtist(artistId: string) {
  const db = createServiceRoleClient();
  const { data: artist } = await db.from("artists").select("id, stripe_account_id").eq("id", artistId).maybeSingle();
  const account = (artist as any)?.stripe_account_id as string | null;
  const items = await owedToArtist(artistId);
  if (!account || items.length === 0) return { paid: [] as OwedItem[], failed: [] as OwedItem[], owed: items };

  const paid: OwedItem[] = [];
  const failed: OwedItem[] = [];
  for (const item of items) {
    try {
      const group = `owed_${item.kind}_${item.ids[0]}`;
      // If an earlier run sent this transfer but couldn't save it, record
      // that one instead of paying again (idempotency keys only last 24h).
      const existing = await stripe.transfers.list({ transfer_group: group, limit: 1 });
      const transfer =
        existing.data[0] ??
        (await transferArtistPayout(
          item.paymentIntentId,
          item.amountCents,
          account,
          group,
          `owed-${item.kind}-${item.ids.join("-")}-${item.amountCents}`
        ));
      await recordTransfer(db, item, transfer.id);
      paid.push(item);
    } catch (err: any) {
      if (isFromOldStripeAccount(err) && (item.kind === "song" || item.kind === "album")) {
        // The sale was charged under a Stripe account Fyby no longer uses,
        // so this account can never pay it out. Mark it so it stops being
        // retried on every dashboard visit; it's settled by hand if needed.
        for (const id of item.ids) {
          await db.from("purchases").update({ stripe_transfer_id: UNPAYABLE_OLD_ACCOUNT }).eq("id", id);
        }
        console.error(`Sale ${item.ids[0]} was charged on an old Stripe account; marked ${UNPAYABLE_OLD_ACCOUNT}.`);
        continue;
      }
      console.error(`Owed ${item.kind} payout ${item.ids[0]} to artist ${artistId} failed:`, err.message);
      failed.push(item);
    }
  }
  return { paid, failed, owed: failed };
}

async function recordTransfer(db: Db, item: OwedItem, transferId: string) {
  switch (item.kind) {
    case "song":
    case "album": {
      // Net per row: the album transfer covers every track row in it.
      for (const id of item.ids) {
        const { data: row } = await db.from("purchases").select("artist_payout_cents").eq("id", id).maybeSingle();
        const diverted = (await divertedFor(db, "purchase_id", [id])).get(id) ?? 0;
        await db
          .from("purchases")
          .update({
            stripe_transfer_id: transferId,
            artist_net_payout_cents: Number((row as any)?.artist_payout_cents ?? 0) - diverted,
          })
          .eq("id", id);
      }
      return;
    }
    case "gift":
      await db.from("gifts").update({ stripe_transfer_id: transferId }).eq("id", item.ids[0]);
      return;
    case "license":
      await db
        .from("license_purchases")
        .update({ stripe_transfer_id: transferId, artist_net_payout_cents: item.amountCents })
        .eq("id", item.ids[0]);
      return;
    case "merch":
      await db.from("merch_orders").update({ stripe_transfer_id: transferId }).eq("id", item.ids[0]);
      return;
    case "superfan":
      await db.from("subscription_payouts").update({ stripe_transfer_id: transferId, status: "paid" }).eq("id", item.ids[0]);
      return;
  }
}

// Vendors (Fyby Vendors marketplace) are paid the same way.
export async function owedToVendor(vendorId: string) {
  const db = createServiceRoleClient();
  const { data } = await db
    .from("vendor_orders")
    .select("id, status, is_pod, vendor_payout_cents, stripe_payment_intent_id, created_at")
    .eq("vendor_id", vendorId)
    .in("status", ["paid", "fulfilled", "sent_to_printer", "test_mode", "shipped"])
    .is("stripe_transfer_id", null)
    .not("stripe_payment_intent_id", "is", null)
    .gt("vendor_payout_cents", 0);
  // Service bookings are paid out the same way but live in their own table.
  const { data: bookings } = await db
    .from("vendor_bookings")
    .select("id, vendor_payout_cents, stripe_payment_intent_id, created_at")
    .eq("vendor_id", vendorId)
    .in("status", ["paid", "fulfilled"])
    .is("stripe_transfer_id", null)
    .not("stripe_payment_intent_id", "is", null)
    .gt("vendor_payout_cents", 0);

  // A print-on-demand order still at "paid" hasn't been accepted by the
  // printer yet, so it isn't owed.
  const orders = ((data ?? []) as any[]).filter((o) => !(o.is_pod && o.status === "paid"));
  return [
    ...orders.map((o) => ({ ...o, table: "vendor_orders" as const })),
    ...((bookings ?? []) as any[]).map((b) => ({ ...b, table: "vendor_bookings" as const })),
  ].map((o) => ({
    table: o.table as "vendor_orders" | "vendor_bookings",
    id: o.id as string,
    paymentIntentId: o.stripe_payment_intent_id as string,
    amountCents: Number(o.vendor_payout_cents),
    createdAt: o.created_at as string,
  }));
}

export async function settleOwedToVendor(vendorId: string) {
  const db = createServiceRoleClient();
  const { data: vendor } = await db.from("vendors").select("stripe_account_id").eq("id", vendorId).maybeSingle();
  const account = (vendor as any)?.stripe_account_id as string | null;
  const orders = await owedToVendor(vendorId);
  if (!account) return { paid: 0, failed: 0 };
  let paid = 0;
  let failed = 0;
  for (const o of orders) {
    try {
      const group = `owed_${o.table === "vendor_bookings" ? "booking" : "vendor"}_${o.id}`;
      const existing = await stripe.transfers.list({ transfer_group: group, limit: 1 });
      const t =
        existing.data[0] ??
        (await transferArtistPayout(o.paymentIntentId, o.amountCents, account, group, `owed-vendor-${o.id}-${o.amountCents}`));
      await db.from(o.table).update({ stripe_transfer_id: t.id }).eq("id", o.id);
      paid++;
    } catch (err: any) {
      console.error(`Owed vendor payout ${o.id} failed:`, err.message);
      failed++;
    }
  }
  return { paid, failed };
}

// Everyone with money waiting, for the admin dashboard.
export async function owedSummary() {
  const db = createServiceRoleClient();
  const { data: artists } = await db
    .from("artists")
    .select("id, stripe_account_id, profiles ( display_name )");
  const rows: { artistId: string; name: string; connected: boolean; count: number; cents: number }[] = [];
  for (const a of (artists ?? []) as any[]) {
    const items = await owedToArtist(a.id);
    if (items.length === 0) continue;
    rows.push({
      artistId: a.id,
      name: a.profiles?.display_name ?? "Unnamed artist",
      connected: Boolean(a.stripe_account_id),
      count: items.length,
      cents: totalCents(items),
    });
  }
  return rows.sort((x, y) => y.cents - x.cents);
}
