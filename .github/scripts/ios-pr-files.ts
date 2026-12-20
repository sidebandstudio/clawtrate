// The files ios.yml's "pr" Simulator job reads, and a key over their content, so a pull request's
// job can reuse an earlier pass when main moved on without changing any of them.
//
//   node .github/scripts/ios-pr-files.ts        the key: sha256 of each file's mode, blob and path
//   node .github/scripts/ios-pr-files.ts list   the files, one a line
//
// It runs before `pnpm install`, so it imports only Node. The set is the app (apps/mobile but its
// unit tests, which also holds the native modules, plugins and assets `expo prebuild` and
// `pod install` read), the files the job's steps run, everything those reach by import, require
// or a path written in a string, followed into packages/, the nearest package.json and tsconfig
// chain of each, and what `pnpm install` reads. A package entry it can't find brings the package.
// test/ci-ios-gate.test.ts follows the job's imports on its own and fails if this leaves one out.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const WORKFLOW = ".github/workflows/ios.yml";
const INSTALL = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"];
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".json", "/index.ts", "/index.tsx"];

/** Each file in the git index (GIT_INDEX_FILE's, if set) with its mode and blob. */
function index(root: string): Map<string, string> {
  const out = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: root, encoding: "utf8" });
  const entries = new Map<string, string>();
  for (const line of out.split("\0").filter(Boolean)) {
    const [entry, path] = line.split("\t") as [string, string];
    entries.set(path, entry);
  }
  return entries;
}

export function files(root = ROOT): string[] {
  const all = index(root);
  const paths = [...all.keys()];
  const under = (dir: string) => paths.filter((path) => path.startsWith(`${dir}/`));
  const read = (path: string) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";

  const set = new Set<string>();
  const followed = new Set<string>();
  const queue: string[] = [];
  // A file listed without following, as a script no step runs, is still followed once something
  // the job reads names it, as Metro's config names page-host.mts.
  const add = (path: string, follow = true) => {
    if (!all.has(path)) return;
    set.add(path);
    if (!follow || followed.has(path)) return;
    followed.add(path);
    queue.push(path);
  };

  /** A path as written, with an extension or index added, or with `folders` every file of one. */
  const reach = (path: string, from: string, folders = true): boolean => {
    if (path === "." || path.startsWith("../")) return false;
    const stem = path.replace(/\.m?js$/, "");
    const file = [...EXTENSIONS.map((end) => path + end), `${stem}.ts`, `${stem}.tsx`].find(
      (each) => all.has(each),
    );
    if (file) add(file);
    // A folder that holds the file naming it is how code finds the repository or its own package.
    else if (folders && !`${from}/`.startsWith(`${path}/`))
      under(path).forEach((each) => add(each));
    return file !== undefined || (folders && under(path).length > 0);
  };

  /** `@clawtrate/<name>[/<entry>]`, by its package's exports, or the whole package. */
  const workspace = (name: string, entry = "") => {
    const dir = ["packages", "apps", "tools"]
      .map((base) => `${base}/${name}`)
      .find((each) => all.has(`${each}/package.json`));
    if (!dir) return;
    const { exports } = JSON.parse(read(`${dir}/package.json`)) as { exports?: unknown };
    const target = (exports as Record<string, unknown> | undefined)?.[`.${entry}`];
    if (typeof target === "string") reach(posix.join(dir, target), dir);
    else under(dir).forEach((each) => add(each));
  };

  const nearest = (file: string, name: string) => {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      const path = dir === "." ? name : `${dir}/${name}`;
      if (all.has(path) || dir === ".") return path;
    }
  };

  const steps = read(WORKFLOW);
  const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
  const commands = [steps, ...[...steps.matchAll(/\bpnpm ([\w:-]+)/g)].map((m) => scripts[m[1]!])];
  for (const command of commands)
    for (const [, path] of (command ?? "").matchAll(/\bnode (\S+\.m?[jt]s)\b/g)) add(path!);
  // The app's own scripts no step runs, as `pnpm credits:build` runs font-licenses.ts, are in the
  // key but not followed: what they import is read only when someone runs them.
  for (const path of under("apps/mobile"))
    if (!path.startsWith("apps/mobile/test/")) add(path, !path.startsWith("apps/mobile/scripts/"));
  // .gitattributes decides how git writes every other file into the checkout.
  for (const path of [WORKFLOW, ".gitattributes", ...INSTALL]) add(path);
  for (const [, glob] of read("pnpm-workspace.yaml").matchAll(/^ {2}- (\S+)\/\*$/gm))
    for (const path of paths)
      if (new RegExp(`^${glob}/[^/]+/package\\.json$`).test(path)) add(path);

  while (queue.length) {
    const file = queue.shift()!;
    const dir = posix.dirname(file);
    add(nearest(file, "package.json"));
    add(nearest(file, "tsconfig.json"));
    const text = read(file);
    if (/(?:^|\/)tsconfig[\w.]*\.json$/.test(file)) {
      const base = /"extends"\s*:\s*"(\.[^"]+)"/.exec(text)?.[1];
      if (base) reach(posix.join(dir, base), file);
      continue;
    }
    if (!CODE.test(file) && !(file.endsWith(".json") && !file.endsWith("package.json"))) continue;
    const code = text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
    // Every string that is a path: from the file's folder (imports, require, new URL(...),
    // join(__dirname, "...")), a file from the repository's root (join(REPO, "...")), or a
    // workspace package. A folder named from the root, or by a bare word, is too often only
    // words, so it is left.
    for (const [, , value] of code.matchAll(/(["'`])([^"'`\s$]+)\1/g)) {
      const scoped = /^@clawtrate\/([^/]+)(\/.+)?$/.exec(value!);
      if (scoped) workspace(scoped[1]!, scoped[2]);
      else if (value!.includes("/") && !reach(posix.join(dir, value!), file))
        reach(posix.normalize(value!), file, false);
      else if (/^[\w.-]+\.\w+$/.test(value!)) reach(posix.join(dir, value!), file, false);
    }
  }
  return [...set].sort();
}

export function key(root = ROOT): string {
  const all = index(root);
  const lines = files(root).map((path) => `${all.get(path)}\t${path}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

if (process.argv[1] === import.meta.filename)
  console.log(process.argv[2] === "list" ? files().join("\n") : key());
