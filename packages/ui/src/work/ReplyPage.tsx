// A visual in a reply uses exactly the fence and frame budget of a delivered page.
// Moving the frame into a native dialog keeps the controls and scroll position where
// the browser supports state-preserving moves. Older browsers reload the same srcdoc.
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "../icons.tsx";
import type { ReplyPage } from "../reply-markup.ts";
import { useLiveFrame } from "./live-frame.ts";
import { PageFrame, useOnScreen, usePreparedPage } from "./PageFrame.tsx";

const drawing = (svg: string) =>
  "<!doctype html><style>:root{color-scheme:light dark}html,body{height:100%;margin:0}body{display:grid;place-items:center}" +
  "body>svg{display:block;max-width:100%;max-height:100%}" +
  // No specificity, so a drawing's own background wins. Half a pixel in, so a fractional box
  // edge never shows white past the drawing's own.
  ":where(body>svg){background:linear-gradient(#fff,#fff) center/calc(100% - 1px) calc(100% - 1px) no-repeat}</style>" +
  svg;

export function ReplyPageView({
  id,
  text,
  page,
  expanded,
  onClose,
}: {
  id: string;
  text: string;
  page: ReplyPage;
  expanded: boolean;
  onClose: () => void;
}) {
  const [onScreen, observe] = useOnScreen<HTMLDivElement>();
  const live = useLiveFrame(onScreen || expanded, expanded);
  const ready = usePreparedPage(live ? (page.kind === "svg" ? drawing(text) : text) : null);
  const title = page.kind === "svg" ? "SVG preview" : "HTML preview";
  const dialog = useRef<HTMLDialogElement>(null);
  const large = useRef<HTMLDivElement>(null);
  const inline = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const frame = document.createElement("div");
    frame.className = "reply-frame-host";
    return frame;
  });

  useLayoutEffect(() => {
    const box = expanded ? large.current : inline.current;
    const modal = dialog.current;
    if (!box || !host || !modal) return;
    if (expanded && !modal.open) modal.showModal();
    if (host.parentNode !== box) {
      if (host.isConnected && box.moveBefore) box.moveBefore(host, null);
      else box.appendChild(host);
    }
    if (!expanded && modal.open) modal.close();
  }, [expanded, host]);

  const body = !ready ? (
    <span className="reply-frame-note">
      {onScreen ? "Expand to show this preview." : "Preparing preview…"}
    </span>
  ) : ready.status === "ready" ? (
    <PageFrame srcdoc={ready.srcdoc} title={title} />
  ) : (
    <span className="reply-frame-note" role="status">
      Couldn’t show this preview. Choose Source to read the code.
    </span>
  );
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={id + "-preview"}
      className="reply-page"
      ref={observe}
    >
      <div className="reply-frame-slot" ref={inline} />
      {host && createPortal(body, host)}
      <dialog
        className="reply-page-dialog"
        ref={dialog}
        aria-label={title}
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <div className="reply-code-head">
          <span className="reply-code-name">{title}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Close preview"
            data-closes-larger={expanded ? "" : undefined}
            onClick={onClose}
          >
            <CloseIcon aria-hidden="true" />
          </button>
        </div>
        <div className="reply-frame-slot" ref={large} />
      </dialog>
    </div>
  );
}
