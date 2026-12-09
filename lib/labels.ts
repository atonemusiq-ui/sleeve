import { createServiceRoleClient } from "@/lib/supabase/service-role";

// Fyby Label Accounts (supabase/labels.sql). Server-only helpers; every
// label write goes through app/actions/labels.ts or app/actions/upload.ts
// after one of these checks.

export type LabelSummary = { id: string; name: string; role: "owner" | "manager" };

export async function labelsForUser(userId: string): Promise<LabelSummary[]> {
  const admin = createServiceRoleClient();
  const { data } = await admin
    .from("label_members")
    .select("role, labels ( id, name )")
    .eq("user_id", userId);
  return (data ?? [])
    .map((row: any) => {
      const label = Array.isArray(row.labels) ? row.labels[0] : row.labels;
      return label ? { id: label.id as string, name: label.name as string, role: row.role } : null;
    })
    .filter((l): l is LabelSummary => Boolean(l))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function isLabelMember(userId: string, labelId: string): Promise<boolean> {
  const admin = createServiceRoleClient();
  const { data } = await admin
    .from("label_members")
    .select("label_id")
    .eq("label_id", labelId)
    .eq("user_id", userId)
    .maybeSingle();
  return Boolean(data);
}

// The roster link between a label the user belongs to and this artist, if
// one is active. With labelId, only that label counts.
export async function managingLink(
  userId: string,
  artistId: string,
  labelId?: string | null
): Promise<{ labelId: string; labelSharePercent: number } | null> {
  const admin = createServiceRoleClient();
  const { data: memberships } = await admin.from("label_members").select("label_id").eq("user_id", userId);
  const labelIds = (memberships ?? []).map((m: any) => m.label_id as string);
  const allowed = labelId ? labelIds.filter((id) => id === labelId) : labelIds;
  if (allowed.length === 0) return null;
  const { data: links } = await admin
    .from("label_artists")
    .select("label_id, label_share_percent")
    .eq("artist_id", artistId)
    .eq("status", "active")
    .in("label_id", allowed);
  const link = (links ?? [])[0] as any;
  return link ? { labelId: link.label_id, labelSharePercent: Number(link.label_share_percent) || 0 } : null;
}
