// What a paste brings when the clipboard holds files. Many programs put a picture of the copied
// text beside the text, and a copied file often brings its name as text, so neither the files nor
// the text alone say what was copied (#7026).

/** What of a paste is added as files, and whether its text goes into the field as well. */
export interface Pasted {
  files: File[];
  text: boolean;
}

/** A picture without a file of its own: a browser calls the clipboard's own picture "image.png". */
const isLoosePicture = (file: File) =>
  file.type.startsWith("image/") && /^image\.\w+$/i.test(file.name);

/** A name without its folder. Finder shows a ":" in it as "/", and may write accents in two parts. */
const bare = (name: string) =>
  name
    .normalize("NFC")
    .trim()
    .split(/[/\\:]/)
    .filter(Boolean)
    .at(-1) ?? "";

/** Every line is the name of one of the files, with or without its folder or its ending. */
function namesOnly(lines: string[], files: File[]): boolean {
  const names = new Set(
    files.flatMap(({ name }) => [bare(name), bare(name).replace(/\.[^.]+$/, "")]),
  );
  return lines.every((line) => names.has(bare(line)));
}

/**
 * Text beside a picture of it is pasted without the picture, and a copied file is added without its
 * name. Where the clipboard doesn't tell, both arrive: no words and no file are lost.
 */
export function pastedFrom(clipboard: Pick<DataTransfer, "files" | "getData">): Pasted {
  const files = Array.from(clipboard.files);
  if (files.length === 0) return { files, text: true };
  // U+FFFC stands for a picture inside copied text.
  const plain = clipboard.getData("text/plain");
  const lines = plain
    .split(/[\r\n]+/)
    .map((line) => line.replaceAll("\uFFFC", "").trim())
    .filter(Boolean);
  if (lines.length === 0) return { files, text: false };
  // With words around an embedded picture, the picture isn't a rendering of the words.
  if (plain.includes("\uFFFC")) return { files, text: true };
  const named = namesOnly(lines, files);
  if (!files.every(isLoosePicture)) return { files, text: !named };
  // A picture copied from a web page can bring its address as text.
  const address = lines.length === 1 && /^(https?|data|blob|file):\S+$/i.test(lines[0]!);
  return { files: named || address ? files : [], text: true };
}
