"use client";

// Opens the Ask Fyby helper (app/HelperWidget.tsx) with a question already
// asked. Usable from server components, which can't call askFyby directly.
import { askFyby } from "./HelperWidget";

export default function AskFybyButton({
  question,
  children,
  className,
}: {
  question: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button type="button" onClick={() => askFyby(question)} className={className}>
      {children}
    </button>
  );
}
