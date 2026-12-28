// Held in a module of its own so the bundled engine loads the ~600 KB page runtime on demand
// when a page is actually compiled or previewed, instead of on every startup.
export type PageRuntime = {
  frame: string;
  worker: string;
  react: string;
  preview: string;
  /** What an app starts from, before its own styles. */
  appStyle: string;
  /** The engine's own look at an app (`app-check.ts`): its host, the frame it is in and its `check`'s words. */
  check: { host: string; frame: string; page: string };
};

declare const __CLAWTRATE_PAGE_RUNTIME__: PageRuntime;

export async function loadPageRuntime(): Promise<PageRuntime> {
  if (typeof __CLAWTRATE_PAGE_RUNTIME__ !== "undefined") return __CLAWTRATE_PAGE_RUNTIME__;
  // Running the development engine straight from TypeScript.
  const entry = "../../pages/build.ts";
  return (await import(/* @vite-ignore */ entry)).pageRuntime();
}
