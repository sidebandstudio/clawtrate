// What a built app's own scripts hold, read as text from its app.asar: nothing in them is run.
import { extractFile, listPackage, uncache } from "@electron/asar";
import { APPS_OFF_TEXT, appsAskedOff } from "../../../packages/engine/src/apps/on.ts";

/**
 * The scripts of the app's main process and of its engine, with what the two share, from the
 * app.asar at `archive`. The engine is a script of its own beside the main bundle.
 */
export function appScripts(archive: string): string[] {
  uncache(archive);
  return (
    listPackage(archive, { isPack: false })
      // Each is read by the name it is listed under, which on Windows has backslashes.
      .map((path) => path.replace(/^[\\/]/, ""))
      .filter((path) => /^out[\\/]main[\\/].+\.js$/.test(path))
      .map((path) => extractFile(archive, path).toString("utf8"))
  );
}

/**
 * Whether `text` holds `value` as one static string literal, delimiters included, in any spelling
 * a bundler emits: double quotes, single quotes, or a template literal with nothing interpolated.
 * Read as text only; nothing in the bundle is run.
 */
export function holdsLiteral(text: string, value: string): boolean {
  const escaped = (quote: string) =>
    value
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replaceAll(quote, `\\${quote}`);
  const template = escaped("`").replace(/\$\{/g, "\\${");
  return [JSON.stringify(value), `'${escaped("'")}'`, `\`${template}\``].some((literal) =>
    text.includes(literal),
  );
}

/**
 * Why the app whose app.asar is at `archive` isn't the one `asked` (`CLAWTRATE_APPS`) names, or
 * undefined when it is: its own engine was built without apps exactly when that was asked for.
 */
export function appsProblem(archive: string, asked: string | undefined): string | undefined {
  const off = appScripts(archive).some((text) => text.includes(APPS_OFF_TEXT));
  if (off === appsAskedOff(asked)) return undefined;
  return `its own engine was built with apps ${off ? "off" : "on"}, and CLAWTRATE_APPS asks for them ${off ? "on" : "off"}`;
}
