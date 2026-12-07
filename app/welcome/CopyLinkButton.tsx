"use client";

import { useState } from "react";

// "Copy my link" on the wizard's final screen.
export default function CopyLinkButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked by the browser; the "View my page" button still works.
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="flex-1 border border-gold/40 text-gold font-mono text-sm rounded-lg px-5 py-3 hover:bg-gold/10"
    >
      {copied ? "Copied ✓" : "Copy my link"}
    </button>
  );
}
