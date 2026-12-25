// A sheet of a Settings page that only explains: its title, what it says, and Done.
import { useId, type ReactNode } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { CloseIcon } from "../icons.tsx";
import { PAGE_TITLE } from "./parts.tsx";

export function InfoSheet({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog
      kind="copy"
      labelledBy={id}
      fallbackFocus={PAGE_TITLE}
      onClose={onClose}
      testId={testId}
    >
      <div className="b-sheet sp-info-sheet">
        <header className="b-head">
          <h2 id={id} tabIndex={-1}>
            {title}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">{children}</div>
        <footer className="b-foot">
          <div className="b-actions">
            <button type="button" className="button" data-variant="primary" onClick={onClose}>
              Done
            </button>
          </div>
        </footer>
      </div>
    </Dialog>
  );
}
