import Image from "next/image";

// Track and album covers are uploaded at whatever size the artist had on
// hand (some are 5-7 MB phone photos), and the storefront shows dozens of
// them at once. Covers stored in Supabase Storage go through next/image so
// visitors get a small, resized WebP for the size it's shown at, loaded
// lazily as it scrolls into view. Anything else (an older external URL) falls
// back to a plain lazy <img>.
//
// The parent must be the sized box (e.g. "w-full aspect-square"); the image
// fills it.
const SUPABASE_PUBLIC_STORAGE = /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\//;

export default function CoverImage({
  src,
  alt = "",
  className = "",
  sizes = "256px",
  priority = false,
}: {
  src: string;
  alt?: string;
  className?: string;
  // How wide the cover is on screen, so the browser picks the right size.
  sizes?: string;
  // Only for a cover that is on screen the moment the page opens.
  priority?: boolean;
}) {
  if (SUPABASE_PUBLIC_STORAGE.test(src)) {
    return (
      <Image
        src={src}
        alt={alt}
        width={512}
        height={512}
        sizes={sizes}
        priority={priority}
        className={`w-full h-full object-cover ${className}`}
      />
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      className={`w-full h-full object-cover ${className}`}
    />
  );
}
