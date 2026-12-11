// Opening Settings › Providers on one subscription's page from elsewhere: a chat's turn that its
// subscription's moved or changed folder stopped. The app takes it.

let handler: ((account: string) => void) | null = null;

/** How the app takes a request to open the page; returns the way to forget it. */
export function setProvidersPageHandler(take: (account: string) => void): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/** Opens `account`'s page under Providers; false when nothing takes it. */
export function requestProvidersPage(account: string): boolean {
  if (!handler) return false;
  handler(account);
  return true;
}
