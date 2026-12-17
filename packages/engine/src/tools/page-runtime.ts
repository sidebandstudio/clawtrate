// Held in a module of its own so the bundled engine loads the ~600 KB page runtime on demand
// when a page is actually compiled or previewed, instead of on every startup.
export type PageRuntime = { frame: string; worker: string; react: string; preview: string };

declare const __CLAWTRATE_PAGE_RUNTIME__: PageRuntime;

export async function loadPageRuntime(): Promise<PageRuntime> {
  if (typeof __CLAWTRATE_PAGE_RUNTIME__ !== "undefined") return __CLAWTRATE_PAGE_RUNTIME__;
  // Running the development engine straight from TypeScript.
  const entry = "../../pages/build.ts";
  return (await import(/* @vite-ignore */ entry)).pageRuntime();
}
