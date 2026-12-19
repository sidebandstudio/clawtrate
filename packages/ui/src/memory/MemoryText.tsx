import { useState } from "react";

/** An item's characters shown before its own Show all. */
export const MEMORY_ITEM_CHARS = 300;

/** An item's text, its long end behind Show all. */
export function MemoryText({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > MEMORY_ITEM_CHARS;
  return (
    <>
      <p>{long && !all ? `${text.slice(0, MEMORY_ITEM_CHARS).trimEnd()}…` : text}</p>
      {long && (
        <button
          type="button"
          className="link-button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}
