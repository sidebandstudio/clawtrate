// Settings -> Advanced -> Credits and licenses: shows upstream credits and full
// third-party license notices. Lazy-loads the generated credits module so it stays
// out of the initial interface bundle.

import { useEffect, useState } from "react";
import { ChevronIcon, ExternalIcon } from "./icons.tsx";
import type { CreditGroup, ShippedNotice } from "./credits-notices.ts";
import "./styles/credits.css";

interface LoadedCredits {
  sections: readonly CreditGroup[];
  notices: readonly ShippedNotice[];
}

let cachedCredits: LoadedCredits | null = null;

function matchesQuery(notice: ShippedNotice, query: string): boolean {
  if (!query) return true;
  if (notice.name.toLowerCase().includes(query)) return true;
  if (notice.license.toLowerCase().includes(query)) return true;
  if (notice.sourceUrl?.toLowerCase().includes(query)) return true;
  if (notice.packages?.some((pkg) => pkg.toLowerCase().includes(query))) return true;
  return false;
}

export function CreditsPane() {
  const [loaded, setLoaded] = useState<LoadedCredits | null>(() => cachedCredits);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (cachedCredits) return;
    let active = true;
    void import("./credits-notices.ts").then(
      (mod) => {
        cachedCredits = { sections: mod.CREDITS_SECTIONS, notices: mod.DESKTOP_NOTICES };
        if (active) setLoaded(cachedCredits);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (failed) {
    return (
      <div className="credits-pane" data-testid="credits-pane">
        <p className="credits-intro" role="alert">
          Couldn&apos;t load the credits and license notices for this build.
        </p>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="credits-pane" data-testid="credits-pane">
        <p className="credits-intro" role="status">
          Loading credits and notices…
        </p>
      </div>
    );
  }

  const query = filter.trim().toLowerCase();
  const visibleNotices = loaded.notices.filter((notice) => matchesQuery(notice, query));

  return (
    <div className="credits-pane" data-testid="credits-pane">
      <p className="credits-intro">
        Clawtrate is MIT licensed and built on open-source software, specifications, typefaces, and
        icon sets.
      </p>

      {loaded.sections.map((group) => (
        <section key={group.title} className="credits-group" aria-label={group.title}>
          <h4>{group.title}</h4>
          <ul className="credits-list">
            {group.items.map((item) => (
              <li key={item.name} className="credits-card">
                <div className="credits-card-head">
                  <a
                    className="credits-card-link"
                    href={item.url}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {item.name}
                    <ExternalIcon />
                  </a>
                  <span className="credits-badge">{item.license}</span>
                </div>
                <p className="credits-card-text">{item.credit}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="credits-notices-section" aria-labelledby="credits-notices-heading">
        <div className="credits-notices-head">
          <h4 id="credits-notices-heading">Third-party notices and licenses</h4>
          <input
            type="search"
            className="credits-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter notices and packages"
            aria-label="Filter notices and packages"
            data-testid="credits-filter"
          />
        </div>
        {visibleNotices.length === 0 ? (
          <p className="credits-intro">No notices match &quot;{filter.trim()}&quot;.</p>
        ) : (
          <div className="credits-notice-list" data-testid="credits-notice-list">
            {visibleNotices.map((notice) => (
              <details key={notice.name} className="b-disclosure credits-notice">
                <summary>
                  <ChevronIcon />
                  <span className="credits-notice-name">{notice.name}</span>
                  <span className="credits-badge">{notice.license}</span>
                </summary>
                <div className="credits-notice-body">
                  {notice.sourceUrl && (
                    <p className="credits-notice-meta">
                      Source:{" "}
                      <a href={notice.sourceUrl} target="_blank" rel="noreferrer noopener">
                        {notice.sourceUrl}
                      </a>
                    </p>
                  )}
                  {notice.packages && notice.packages.length > 1 && (
                    <p className="credits-notice-meta">Includes: {notice.packages.join(", ")}</p>
                  )}
                  <pre className="credits-license-text">{notice.text}</pre>
                </div>
              </details>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
