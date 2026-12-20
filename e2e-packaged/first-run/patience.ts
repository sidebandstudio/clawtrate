/**
 * The walk's own time, from the driver's start. The job has 30 minutes, and before the walk
 * checkout, install and the app's build took up to about 3 minutes on the
 * slowest runners so far: 18 minutes leaves room for a build twice as slow and the upload.
 */
export const WALK_BUDGET_MS = 18 * 60_000;

/** Kept back at the end of the walk to finish the observation and write the result. */
export const RESULT_RESERVE_MS = 2 * 60_000;
