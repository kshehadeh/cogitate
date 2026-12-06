import { useEffect, useRef, useState } from "react";
import type { GraphViewNode } from "../memory/graph-view";
import { api, errorMessage, type Preview } from "./api";

function prepareMarkdown(html: string) {
  // The API renders Markdown with raw HTML disabled. Restrict the generated links
  // to external HTTP(S) URLs, and show image alt text without loading images.
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const link of template.content.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (/^https?:\/\//i.test(link.getAttribute("href") ?? "")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link.removeAttribute("href");
    }
  }
  for (const image of template.content.querySelectorAll("img")) {
    image.replaceWith(document.createTextNode(image.alt));
  }
  return template.innerHTML;
}

export function PreviewDialog({ node, onClose }: { node: GraphViewNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [content, setContent] = useState<Preview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    const request = new AbortController();
    api.preview(node, request.signal).then((preview) => {
      if (!request.signal.aborted) setContent({ ...preview, html: prepareMarkdown(preview.html) });
    }).catch((error) => {
      if (!request.signal.aborted) setError(errorMessage(error));
    });
    return () => request.abort();
  }, [node]);

  return (
    <dialog id="preview" ref={dialog} aria-labelledby="preview-title" aria-describedby="preview-detail" onClose={onClose}>
      <header className="preview-header">
        <div>
          <h2 id="preview-title">{content?.title ?? node.label}</h2>
          <p id="preview-detail">{content?.detail}</p>
        </div>
        <form method="dialog"><button type="submit">Close</button></form>
      </header>
      <article id="preview-body" aria-live="polite">
        {content ? <div dangerouslySetInnerHTML={{ __html: content.html }} /> : error || "Loading…"}
        {content?.quote && <blockquote>{content.quote}</blockquote>}
      </article>
    </dialog>
  );
}
