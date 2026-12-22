/**
 * What a sweep tells the engine's log when a file no task holds can't be removed for a reason other
 * than another program holding it open on Windows: never the file's name or path, nor the
 * system's words. The file stays, and each later sweep tries it again. In a module of its own, with
 * no imports, so the desktop app's main process can print it without loading the engine.
 */
export const FILE_NOT_REMOVED_LINE =
  "A file no task needs any more could not be removed; the engine tries again later.";
