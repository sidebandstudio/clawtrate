// The sites a bot's reply links, as small cards under it (#4314), in the family of the files it
// hands over. Each card is a link with the same address as the one in the words, and the same way
// of leaving the app, named by the site alone: it shows no preview and fetches nothing, not even
// an icon. The cards are read from the links the reply's words draw, once its message is whole, so
// a card never names a link that isn't on the screen; the words a reply quotes in a block's
// Preview are not its own links.
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LinkIcon } from "./icons.tsx";
import { sitesOf } from "./link-sites.ts";

/** Where a web link in a reply's words says it is drawn; null where links get no card. */
const DrawnLinks = createContext<((anchor: HTMLAnchorElement, href: string) => () => void) | null>(
  null,
);

/** A web link in Markdown: it leaves the app, and the host opens it in the system browser. */
export function WebLink({ href, children }: { href: string; children: ReactNode }) {
  const drawn = useContext(DrawnLinks);
  const anchor = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(
    () => (drawn && anchor.current ? drawn(anchor.current, href) : undefined),
    [drawn, href],
  );
  return (
    <a ref={anchor} href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/** Words drawn inside a reply that aren't its own, such as a block's Preview: no cards. */
export function WithoutLinkSites({ children }: { children: ReactNode }) {
  return <DrawnLinks.Provider value={null}>{children}</DrawnLinks.Provider>;
}

/** A bot's whole reply, and under it the cards of the sites its words link (`sitesOf`). */
export function WithLinkSites({ children }: { children: ReactNode }) {
  const [links] = useState(() => new Map<HTMLAnchorElement, string>());
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const drawn = useCallback(
    (anchor: HTMLAnchorElement, href: string) => {
      links.set(anchor, href);
      changed();
      return () => {
        links.delete(anchor);
        changed();
      };
    },
    [links],
  );
  // In the order the words draw them, whichever was drawn first.
  const inOrder = [...links].sort(([a], [b]) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
  const sites = sitesOf(inOrder.map(([anchor, href]) => ({ href, words: anchor.textContent })));
  return (
    <>
      <DrawnLinks.Provider value={drawn}>{children}</DrawnLinks.Provider>
      {sites.length > 0 && (
        <div className="link-sites" data-testid="link-sites">
          {sites.map(({ key, href, shown, full }) => (
            <a
              key={key}
              className="link-site"
              data-testid="link-site"
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              {...(shown === full ? {} : { title: full, "aria-label": full })}
            >
              <LinkIcon />
              <SiteName name={shown} />
            </a>
          ))}
        </div>
      )}
    </>
  );
}

/** A site's name, its parts always in their own order, whichever way each part's letters run. */
function SiteName({ name }: { name: string }) {
  return (
    <bdi dir="ltr">
      {name.split(/([.:])/).map((part, at) => (
        <Fragment key={at}>{at % 2 === 0 ? <bdi>{part}</bdi> : part}</Fragment>
      ))}
    </bdi>
  );
}
