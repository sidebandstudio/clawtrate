// A link in a bot's words never reads a path. Only an exact reference to a file the
// engine already handed this task may open the reader, with the row's own identity: the engine
// points a saved reply's link to a file in the bot's folder at that file. Any other file link
// keeps its label and shows its path in code to copy, with no card and nothing to press.
import { type ConnectionState, type Transcript } from "@clawtrate/core";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { FileIcon } from "./icons.tsx";
import { FILE_LINK, fileLinkPath, labelHasPath } from "./link-paths.ts";
import { shownStamp, type ShownStamp } from "./stamp.ts";
import { WorkLinksContext } from "./work/links.tsx";
import { handedFiles, rowOf, type Handed } from "./work/reader-steps.ts";

/** An unhanded file link's fallback: its label, followed by its path in code when not repeated. */
export function unhandedFileLink(
  url: string,
  label: string,
  children: ReactNode,
  after = "",
): ReactNode {
  const path = fileLinkPath(url);
  if (!path || labelHasPath(label, path))
    return (
      <>
        {children}
        {after}
      </>
    );
  const named = label.trim().length > 0;
  const code = (
    <span className="md-code-run">
      {named ? (
        <>
          <span data-counted="">
            (<code>{path}</code>)
          </span>
          {after}
        </>
      ) : (
        <>
          <code data-counted="">{path}</code>
          {after}
        </>
      )}
    </span>
  );
  return named ? (
    <>
      {children}
      <span data-counted=""> </span>
      {code}
    </>
  ) : (
    code
  );
}

type Files = {
  taskKey: string;
  shown: ShownStamp;
  files: ReadonlyMap<string, Handed>;
};

const FilesContext = createContext<Files | null>(null);

export function ReplyFiles({
  connection,
  taskKey,
  transcript,
  children,
}: {
  connection: ConnectionState;
  taskKey: string;
  transcript: Transcript | undefined;
  children: ReactNode;
}) {
  const files = useMemo(() => {
    const found = new Map<string, Handed>();
    if (!connection.engine || !connection.gatewayId || taskKey !== transcript?.sessionKey)
      return found;
    const prefix =
      FILE_LINK +
      encodeURIComponent(connection.gatewayId) +
      "/" +
      encodeURIComponent(taskKey) +
      "/";
    for (const item of handedFiles(transcript)) {
      if (item.file.artifactId) found.set(prefix + encodeURIComponent(item.file.artifactId), item);
    }
    return found;
  }, [connection.engine, connection.gatewayId, taskKey, transcript]);
  return (
    <FilesContext.Provider value={{ taskKey, shown: shownStamp(connection), files }}>
      {children}
    </FilesContext.Provider>
  );
}

export function ReplyFileLink({
  url,
  label = "",
  after = "",
  children,
}: {
  url: string;
  label?: string;
  after?: string;
  children: ReactNode;
}) {
  const context = useContext(FilesContext);
  const open = useContext(WorkLinksContext)?.openArtifact;
  const handed = context?.files.get(url);
  if (context && handed && open) {
    const { file, sentAt } = handed;
    const { taskKey, shown } = context;
    return (
      <button
        type="button"
        className="reply-file-link"
        data-counted={label}
        onClick={() => open({ file, taskKey, sentAt, shown, rowId: rowOf(file) })}
      >
        <FileIcon aria-hidden="true" />
        <bdi>{file.name}</bdi>
      </button>
    );
  }

  return unhandedFileLink(url, label, children, after);
}
