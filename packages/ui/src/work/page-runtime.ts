// Held in its own dynamically imported chunk so the ~380 KB page runtime is only loaded when
// an interactive page is actually rendered, and referenced once so Vite defines never duplicate it.
declare const __CLAWTRATE_PAGE_RUNTIME__: { frame: string; worker: string };

export const pageRuntime = __CLAWTRATE_PAGE_RUNTIME__;
