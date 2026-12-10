// The errors this client adds to core's own.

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
  constructor(message = "The engine didn't confirm it.") {
    super(message);
    this.name = "OutcomeUnknownError";
  }
}
