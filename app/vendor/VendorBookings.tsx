"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { acceptVendorBooking, declineVendorBooking, markVendorBookingFulfilled } from "@/app/actions/vendors";
import { formatCents } from "@/lib/vendors";

type Booking = {
  id: string;
  product_title: string;
  status: "requested" | "accepted" | "paid" | "declined" | "expired" | "canceled" | "fulfilled";
  listed_price_cents: number;
  final_price_cents: number | null;
  requested_date: string | null;
  requested_time: string | null;
  location: string | null;
  notes: string | null;
  buyer_email: string | null;
  buyer_phone: string | null;
  vendor_payout_cents: number | null;
  created_at: string;
};

function formatDate(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

const STATUS_LABEL: Record<Booking["status"], { text: string; cls: string }> = {
  requested: { text: "New request", cls: "text-gold" },
  accepted: { text: "Accepted · awaiting payment", cls: "text-gold" },
  paid: { text: "✓ Paid", cls: "text-forest" },
  fulfilled: { text: "✓ Completed", cls: "text-forest" },
  declined: { text: "Declined", cls: "text-rust" },
  expired: { text: "Expired", cls: "text-paper/50" },
  canceled: { text: "Canceled", cls: "text-paper/50" },
};

export default function VendorBookings({ bookings }: { bookings: Booking[] }) {
  if (bookings.length === 0) {
    return (
      <p className="font-mono text-sm text-paper/50">
        No booking requests yet. When someone requests one of your services, it shows here for you to accept or decline.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {bookings.map((b) => (
        <BookingRow key={b.id} booking={b} />
      ))}
    </div>
  );
}

function BookingRow({ booking }: { booking: Booking }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [acceptingOpen, setAcceptingOpen] = useState(false);
  const [decliningOpen, setDecliningOpen] = useState(false);
  const [price, setPrice] = useState((booking.listed_price_cents / 100).toFixed(2));
  const [message, setMessage] = useState("");

  const status = STATUS_LABEL[booking.status];
  const priceCents = booking.final_price_cents ?? booking.listed_price_cents;
  const isNew = booking.status === "requested";
  const isPaid = booking.status === "paid";

  function run(action: (f: FormData) => Promise<unknown>, extra: Record<string, string>) {
    start(async () => {
      const f = new FormData();
      f.set("bookingId", booking.id);
      for (const [k, v] of Object.entries(extra)) f.set(k, v);
      await action(f);
      setAcceptingOpen(false);
      setDecliningOpen(false);
      router.refresh();
    });
  }

  return (
    <div className={`border rounded-lg px-5 py-4 flex flex-col gap-2 ${isNew ? "border-gold/50 bg-gold/5" : "border-paper/15 bg-paper/5"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <span className="font-display text-base">{booking.product_title}</span>
          <p className="font-mono text-[11px] text-paper/50">
            {new Date(booking.created_at).toLocaleString()} · <span className={status.cls}>{status.text}</span>
          </p>
        </div>
        <span className="font-mono text-sm text-forest">
          {isPaid || booking.status === "fulfilled"
            ? `You earned ${formatCents(booking.vendor_payout_cents ?? 0)}`
            : formatCents(priceCents)}
        </span>
      </div>

      <div className="font-mono text-xs text-paper/70 flex flex-col gap-0.5">
        {booking.requested_date && (
          <div className="text-paper/90">🗓️ {formatDate(booking.requested_date)}{booking.requested_time ? ` · ${booking.requested_time}` : ""}</div>
        )}
        {booking.location && <div>📍 {booking.location}</div>}
        {booking.notes && <div className="whitespace-pre-line">📝 {booking.notes}</div>}
        {booking.buyer_email && <div>✉️ {booking.buyer_email}</div>}
        {booking.buyer_phone && <div>📞 {booking.buyer_phone}</div>}
      </div>

      {/* New request → accept / decline */}
      {isNew && !acceptingOpen && !decliningOpen && (
        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            disabled={pending}
            onClick={() => setAcceptingOpen(true)}
            className="font-mono text-xs px-3 py-1.5 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-50"
          >
            Accept
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setDecliningOpen(true)}
            className="font-mono text-xs px-3 py-1.5 rounded border border-paper/25 text-paper/70 hover:bg-paper/10 disabled:opacity-50"
          >
            Decline
          </button>
        </div>
      )}

      {isNew && acceptingOpen && (
        <div className="flex flex-col gap-2 pt-1 border-t border-paper/10 mt-1">
          <label className="font-mono text-[11px] text-paper/60">
            Price (you can adjust it)
            <div className="flex items-center gap-1 mt-1">
              <span className="font-mono text-sm text-paper/70">$</span>
              <input
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                inputMode="decimal"
                className="w-28 bg-paper/5 border border-paper/20 rounded px-2 py-1.5 font-mono text-xs text-paper"
              />
            </div>
          </label>
          <label className="font-mono text-[11px] text-paper/60">
            Message to the customer (optional)
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Confirm the time, add any details…"
              className="w-full mt-1 bg-paper/5 border border-paper/20 rounded px-2 py-1.5 font-mono text-xs text-paper resize-none"
            />
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={() => run(acceptVendorBooking, { finalPrice: price, message })}
              className="font-mono text-xs px-3 py-1.5 rounded bg-gold text-ink font-semibold hover:opacity-90 disabled:opacity-50"
            >
              {pending ? "Sending…" : "Accept & send pay link"}
            </button>
            <button type="button" disabled={pending} onClick={() => setAcceptingOpen(false)} className="font-mono text-xs text-paper/50 hover:text-paper">
              Cancel
            </button>
          </div>
        </div>
      )}

      {isNew && decliningOpen && (
        <div className="flex flex-col gap-2 pt-1 border-t border-paper/10 mt-1">
          <label className="font-mono text-[11px] text-paper/60">
            Reason (optional, shown to the customer)
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              maxLength={500}
              className="w-full mt-1 bg-paper/5 border border-paper/20 rounded px-2 py-1.5 font-mono text-xs text-paper resize-none"
            />
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={() => run(declineVendorBooking, { message })}
              className="font-mono text-xs px-3 py-1.5 rounded border border-rust/40 text-rust hover:bg-rust/10 disabled:opacity-50"
            >
              {pending ? "Declining…" : "Decline request"}
            </button>
            <button type="button" disabled={pending} onClick={() => setDecliningOpen(false)} className="font-mono text-xs text-paper/50 hover:text-paper">
              Cancel
            </button>
          </div>
        </div>
      )}

      {booking.status === "accepted" && (
        <p className="font-mono text-[11px] text-paper/50 pt-1">Waiting for the customer to pay. They were emailed a secure link.</p>
      )}

      {isPaid && (
        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            disabled={pending}
            onClick={() => run(markVendorBookingFulfilled, {})}
            className="font-mono text-xs px-3 py-1.5 rounded border border-forest/40 text-forest hover:bg-forest/10 disabled:opacity-50"
          >
            {pending ? "Saving…" : "Mark completed"}
          </button>
        </div>
      )}
    </div>
  );
}
