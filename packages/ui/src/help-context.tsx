import type { HelpSubject } from "@clawtrate/core";
import { createContext, useContext, type ReactNode } from "react";
import { HELP_WORDS } from "./help-prompt.ts";

/** Opens Get help, about a bot's failure when given one; null outside the app (a page that can't). */
type OpenHelpFn = (subject?: HelpSubject) => void;
const OpenHelp = createContext<OpenHelpFn | null>(null);

export function HelpProvider({
  open,
  children,
}: {
  /** Null where the app offers no Get help. */
  open: OpenHelpFn | null;
  children: ReactNode;
}) {
  return <OpenHelp.Provider value={open}>{children}</OpenHelp.Provider>;
}

/** The function that opens Get help, or null where the app offers none. */
export const useOpenHelp = () => useContext(OpenHelp);

/** "Get help", beside a failure's own Try again. Nothing where the app offers no Help. */
export function GetHelpButton({
  size = "sm",
  subject,
  quiet = true,
}: {
  /** Null for the ordinary height, beside a button that has it. */
  size?: "sm" | "lg" | null;
  /** The bot whose failure this button is under, with that run or routine. */
  subject?: HelpSubject;
  /** False where it sits on a card: there it is an ordinary button, with its fill. */
  quiet?: boolean;
}) {
  const open = useOpenHelp();
  if (!open) return null;
  return (
    <button
      type="button"
      className="button"
      data-size={size ?? undefined}
      data-variant={quiet ? "quiet" : undefined}
      data-testid="get-help"
      onClick={() => open(subject)}
    >
      {HELP_WORDS.title}
    </button>
  );
}
