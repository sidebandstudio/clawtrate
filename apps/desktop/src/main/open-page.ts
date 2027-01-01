// The web pages the app opens in the system's browser. An address is never put in an error or a log: a
// sign-in's page is its person's alone (#8994).

type Open = (url: string) => Promise<void>;

/** Links leave the app only for the web: http and https open in the system browser. */
export function openExternally(raw: string, open: Open): void {
  const protocol = URL.parse(raw)?.protocol;
  // Refused, there is nothing to tell here, and the refusal can hold the address.
  if (protocol === "http:" || protocol === "https:") void open(raw).catch(() => {});
}

/** Opens an https page the app's own page asks for: whether the system could. */
export async function openPage(fromApp: boolean, raw: unknown, open: Open): Promise<boolean> {
  if (!fromApp || typeof raw !== "string" || URL.parse(raw)?.protocol !== "https:") return false;
  try {
    await open(raw);
    return true;
  } catch {
    return false;
  }
}
