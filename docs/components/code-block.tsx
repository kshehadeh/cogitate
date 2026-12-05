"use client";

import { useEffect, useId, useRef, useState } from "react";

export function CodeBlock({ children, language }: { children: string; language?: string }) {
  const id = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [canCopy, setCanCopy] = useState(false);
  const [status, setStatus] = useState("Copy");

  useEffect(() => {
    setCanCopy(window.isSecureContext && Boolean(navigator.clipboard));
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);

  async function copy() {
    if (timer.current) clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(children);
      setStatus("Copied");
    } catch {
      setStatus("Select to copy");
    }
    timer.current = setTimeout(() => setStatus("Copy"), 2000);
  }

  return (
    <pre>
      <code id={id} className={language ? `language-${language}` : undefined}>{children}</code>
      {canCopy && (
        <button type="button" className="copy-button" aria-label="Copy code example" aria-describedby={id} onClick={copy}>
          <span aria-live="polite">{status}</span>
        </button>
      )}
    </pre>
  );
}
