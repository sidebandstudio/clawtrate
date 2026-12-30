// The Library's search field, and the menu beside it that filters by kind and orders the list.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { composing } from "../held-keys.ts";
import { CheckIcon, CloseIcon, SearchIcon, SortIcon } from "../icons.tsx";
import { LIBRARY_KINDS, LIBRARY_SORTS, type LibraryFilter } from "./library.ts";

/**
 * The search matches file names and the folders they are in, never the text inside files, and
 * says so (#3864).
 */
export const LIBRARY_SEARCH = "Search file names and folders";
/** Said under "No matching files". */
export const LIBRARY_SEARCH_SCOPE =
  "Search matches file names and folders, not the text inside files.";

export function LibrarySearch({
  filter,
  onFilter,
  status,
}: {
  filter: LibraryFilter;
  onFilter: (next: LibraryFilter) => void;
  /** "3 of 12 files" while something narrows the list; said to a screen reader as it changes. */
  status: string | null;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const kind = LIBRARY_KINDS.find((each) => each.id === filter.kind)!;

  // A press or focus anywhere else closes the menu.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !toggle.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open)
      menu.current
        ?.querySelector<HTMLElement>('button[aria-pressed="true"]')
        ?.focus({ preventScroll: true });
  }, [open]);

  const choose = (next: Partial<LibraryFilter>) => {
    onFilter({ ...filter, ...next });
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event)) return;
    if (event.key === "Escape") {
      if (open) {
        setOpen(false);
        toggle.current?.focus();
      } else if (filter.query) {
        onFilter({ ...filter, query: "" });
        field.current?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    } else if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const items = [...(menu.current?.querySelectorAll<HTMLElement>("button") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
      event.preventDefault();
    }
  };
  const option = (label: string, chosen: boolean, next: Partial<LibraryFilter>) => (
    <button key={label} type="button" aria-pressed={chosen} onClick={() => choose(next)}>
      {label}
      {chosen && <CheckIcon />}
    </button>
  );
  const narrowed = filter.kind !== "all" || filter.sort !== "newest";

  return (
    <div className="library-search" onKeyDown={onKeyDown}>
      <div className="library-finder">
        <SearchIcon />
        <input
          ref={field}
          type="search"
          placeholder={LIBRARY_SEARCH}
          aria-label={LIBRARY_SEARCH}
          value={filter.query}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onFilter({ ...filter, query: event.target.value })}
        />
        {filter.query && (
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            data-size="sm"
            aria-label="Clear search"
            title="Clear search"
            onClick={() => {
              onFilter({ ...filter, query: "" });
              field.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
        )}
        <button
          ref={toggle}
          type="button"
          className="library-filter"
          data-on={narrowed || undefined}
          aria-label="Filter and sort"
          title="Filter and sort"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <SortIcon />
          {filter.kind !== "all" && <span>{kind.label}</span>}
        </button>
      </div>
      {open && (
        <div className="library-menu" role="group" aria-label="Filter and sort options" ref={menu}>
          {LIBRARY_KINDS.map((each) =>
            option(each.label, filter.kind === each.id, { kind: each.id }),
          )}
          <hr />
          {LIBRARY_SORTS.map((each) =>
            option(each.label, filter.sort === each.id, { sort: each.id }),
          )}
        </div>
      )}
      {status && (
        <p className="library-count" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
