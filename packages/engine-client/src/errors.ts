// The errors this client adds to core's own.
import { ENGINE_UNCONFIRMED } from "@clawtrate/core";

export const NOT_AVAILABLE = "This isn't available yet.";

/** The refusal of a command this engine does not answer: never a silent nothing. */
export class NotAvailable extends Error {
  constructor() {
    super(NOT_AVAILABLE);
    this.name = "NotAvailable";
  }
}

/**
 * The engine's answer did not come, though it was asked again with the same id: whether it took
 * effect is not known. Named as core's own, which the screens tell apart by its name.
 */
export class OutcomeUnknownError extends Error {
  /**
   * The ids the engine made, when its answer came and only the shell's catching up to it was
   * lost: the command was taken, and these are what it made.
   */
  readonly made: readonly string[] | undefined;
  /** When the engine took it, where its answer came and said so (`Committed.at`). */
  readonly at: number | undefined;
  constructor(message = ENGINE_UNCONFIRMED, made?: readonly string[], at?: number) {
    super(message);
    this.name = "OutcomeUnknownError";
    this.made = made;
    this.at = at;
  }
}

/**
 * A read sent once (`readNow`) whose connection ended before its answer came: it is never sent
 * again, on this connection or the next. Not a refusal: the engine said nothing of it.
 */
export class ReadCutOff extends Error {
  constructor() {
    super("The connection ended before this read was answered.");
    this.name = "ReadCutOff";
  }
}

/**
 * A message waiting here behind the ones before it (`Shown.queue`) that never went, because one of
 * them came back: that one says why, in these words.
 */
export class CameBack extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "CameBack";
  }
}

/**
 * A message that comes back to the composer after its connection ended, with why, in the words the
 * person reads. `kind` when the task may hold it, or when the person took it back.
 */
export class GivenBack extends Error {
  readonly kind: "send-unsure" | "send-taken-back" | undefined;
  constructor(message: string, kind?: "send-unsure" | "send-taken-back") {
    super(message);
    this.name = "GivenBack";
    this.kind = kind;
  }
}

/** A message waiting here behind the ones before it, cancelled or taken back before it went. */
export class Withdrawn extends Error {
  constructor() {
    super();
    this.name = "Withdrawn";
  }
}
