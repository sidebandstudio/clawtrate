// What the Library's search, kind filter and order keep of a task's files. Nothing is kept
// anywhere: the choices live while the task's Library is open. "Pinned" keeps the pinned files
// (`library-pins.ts`), whatever their kind.

export type LibraryKind = "all" | "pdf" | "word" | "markdown" | "pinned";
export type LibrarySort = "newest" | "name";

/** The kinds the filter offers, in its menu's order. */
export const LIBRARY_KINDS: readonly { id: LibraryKind; label: string }[] = [
  { id: "all", label: "All files" },
  { id: "pdf", label: "PDF" },
  { id: "word", label: "Word" },
  { id: "markdown", label: "Markdown" },
  { id: "pinned", label: "Pinned" },
];

export const LIBRARY_SORTS: readonly { id: LibrarySort; label: string }[] = [
  { id: "newest", label: "Newest first" },
  { id: "name", label: "Name A to Z" },
];

const ENDINGS: Record<Exclude<LibraryKind, "all" | "pinned">, readonly string[]> = {
  pdf: ["pdf"],
  word: ["doc", "docx", "odt", "rtf"],
  markdown: ["md", "markdown", "mdx"],
};

/** Whether a file of this name is of the kind: by its ending, case aside. Any name may be pinned. */
export function isKind(name: string, kind: LibraryKind): boolean {
  if (kind === "all" || kind === "pinned") return true;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return ENDINGS[kind].includes(name.slice(dot + 1).toLowerCase());
}

export type LibraryFilter = { query: string; kind: LibraryKind; sort: LibrarySort };

export const NO_FILTER: LibraryFilter = { query: "", kind: "all", sort: "newest" };

/** Whether anything narrows the list: a query or a kind. The order alone narrows nothing. */
export const narrowing = (filter: LibraryFilter) =>
  filter.query.trim() !== "" || filter.kind !== "all";

/** A name as it is searched: case aside, and an accent one with its letter, as a Mac may not save it. */
export const folded = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * The files that hold the query (in `searched`, case aside) and are of the kind, in the order
 * chosen: as given (newest first) or by name.
 */
export function shownFiles<T>(
  files: readonly T[],
  filter: LibraryFilter,
  nameOf: (file: T) => string,
  searched: (file: T) => string = nameOf,
): T[] {
  const query = folded(filter.query.trim());
  const kept = files.filter(
    (file) =>
      (!query || folded(searched(file)).includes(query)) && isKind(nameOf(file), filter.kind),
  );
  return filter.sort === "name"
    ? kept.sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }))
    : kept;
}
