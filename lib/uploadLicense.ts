import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_LICENSE_MB } from "@/lib/songRights";
import { friendlyUploadError, safeFileName } from "@/lib/uploadFile";

export function licenseFileError(file: File | null): string | null {
  if (!file) return null;
  if (!/\.(pdf|png|jpe?g)$/i.test(file.name)) return "The license has to be a PDF, PNG or JPG.";
  if (file.size > MAX_LICENSE_MB * 1024 * 1024) return `The license file has to be under ${MAX_LICENSE_MB} MB.`;
  return null;
}

// Licenses go in the private track-audio bucket, whose rules already limit
// each folder to that artist and their label.
export async function uploadLicense(supabase: SupabaseClient, artistId: string, file: File): Promise<string> {
  const path = `${artistId}/licenses/${Date.now()}-${safeFileName(file.name, "license")}`;
  const { error } = await supabase.storage.from("track-audio").upload(path, file);
  if (error) throw new Error(`License upload failed: ${friendlyUploadError(0, error.message)}`);
  return path;
}
