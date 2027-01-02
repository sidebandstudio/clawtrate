import { CloseIcon } from "./icons.tsx";

const examples = [
  ["Make me a small app", "Make me a small app to track my reading list."],
  ["Do something every morning", "Every morning, ask me what I want to get done today."],
  ["Work with a file", "Summarize the file I attach and list the next steps.", "file"],
] as const;

export function FirstSuggestions({
  choose,
}: {
  /** `withFile`: the words name a file, so the person chooses one next. */
  choose: (words?: string, withFile?: boolean) => void;
}) {
  return (
    <div className="first-suggestions" role="group" aria-label="Things to try">
      <div>
        {examples.map(([label, words, file]) => (
          <button
            type="button"
            key={label}
            className="button"
            data-size="sm"
            onClick={() => choose(words, file !== undefined)}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Dismiss suggestions"
        onClick={() => choose()}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
