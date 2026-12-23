// What connecting adds to an account's page: the button of a next step, the row of a permission
// its sign-in doesn't hold, and what the last sign-in or removal came to.

import type { ReactNode } from "react";
import { SettingsRow } from "../settings/parts.tsx";
import { CONNECT_WORDS, GOOGLE_CONNECTIONS } from "./connect-words.ts";

/** A next step at a row's end, which opens a card. It waits, holding the keyboard, while busy. */
export function StepButton({
  word,
  label,
  primary = false,
  busy,
  onPress,
}: {
  word: string;
  /** Its name, when its word alone doesn't say what it is for. */
  label?: string;
  primary?: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={primary ? "primary" : undefined}
      aria-haspopup="dialog"
      aria-label={label}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
    >
      {word}
    </button>
  );
}

/** A permission the account's sign-in doesn't hold, with the way to add it in its switch's place. */
export function AddPermissionRow({
  name,
  busy,
  onAdd,
  ...look
}: {
  name: string;
  icon: ReactNode;
  info: ReactNode;
  line: string;
  testId: string;
  busy: boolean;
  onAdd: () => void;
}) {
  return (
    <SettingsRow {...look} title={name}>
      <StepButton
        word={CONNECT_WORDS.addPermission}
        label={`${CONNECT_WORDS.addPermission}, ${name}`}
        busy={busy}
        onPress={onAdd}
      />
    </SettingsRow>
  );
}

/** What an account's last sign-in or removal came to. */
export type Said = { text: string; tone: "ok" | "error"; google?: true };

/** That, under the account's card: what went well is also said through Settings' announcer. */
export function SaidLine({ said }: { said: Said }) {
  return (
    <p
      className="cx-said"
      data-tone={said.tone}
      role={said.tone === "error" ? "alert" : undefined}
      data-testid="access-said"
    >
      {said.text}
      {said.google && (
        <>
          {" "}
          <a href={GOOGLE_CONNECTIONS} target="_blank" rel="noreferrer noopener">
            {CONNECT_WORDS.openGoogle}
          </a>
        </>
      )}
    </p>
  );
}
