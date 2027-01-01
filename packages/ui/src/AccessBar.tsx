import type { ConnectionState } from "@clawtrate/core";
import type { RefObject } from "react";
import { CopyFace, CopySaid, useCopied } from "./copied.tsx";
import { CopyIcon, EyeIcon } from "./icons.tsx";

/**
 * What stands in the composer's place on the read tier (conversation.md,
 * section 3). It asks for nothing: the engine gives a device its access when
 * it is let in.
 */
export function AccessBar({ bot, connection }: { bot: string; connection: ConnectionState }) {
  return (
    <footer className="composer" data-readonly="true">
      <div className="composer-inner">
        <section className="access-bar" role="region" aria-label="Access" data-testid="access-bar">
          <div className="access-row">
            <EyeIcon />
            <span className="shelf-text" aria-live="polite">
              {/* The engine sends a read-only device the requests; the gateway doesn't. */}
              {connection.engine ? (
                <>
                  <b>Read-only.</b> You can follow {bot}'s work and read its approvals and questions
                  here, but not answer them.
                </>
              ) : (
                <>
                  <b>Read-only.</b> You can follow {bot}'s work here. Approvals and questions aren't
                  shown on this connection.
                </>
              )}
            </span>
          </div>
        </section>
      </div>
    </footer>
  );
}

/** A small copy button for one value on the screen, named for exactly what it copies. */
export function CopyValue({
  value,
  label,
  shown,
}: {
  value: string;
  label: string;
  shown: RefObject<Element | null>;
}) {
  const { copied, said, copy } = useCopied(shown);
  return (
    <>
      <CopySaid said={said} />
      <button
        type="button"
        className="icon-button copy"
        data-variant="quiet"
        aria-label={label}
        title={copied ? "Copied" : label}
        data-copied={copied || undefined}
        onClick={() => void copy(value)}
      >
        <CopyFace copied={copied}>
          <CopyIcon />
        </CopyFace>
      </button>
    </>
  );
}
