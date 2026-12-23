// What a look waits for a program's list of models.

/**
 * How long a look waits for the models, then goes on without them: well inside the look's own
 * deadline, so a slow list never makes a signed-in program look signed out.
 */
export const MODELS_READ_MS = 8_000;
/** How long a program asked for its plan's limits has to give them; within the wait above. */
export const LIMITS_READ_MS = 5_000;
