// A stand-in for xcrun where connections.node is compiled (packaging/connections.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How the stand-in goes: it ends well, fails, or never ends. */
export type Compiler = "ends" | "fails" | "hangs";

/** How the stand-in was called, as `calls` gives it. */
export interface Call {
  args: string[];
  input: string;
  temp: string;
  mode: number;
  /** The Google sign-in settings in its environment, by name. */
  named: string[];
}

/**
 * Puts the stand-in in `kept` and gives its path. It notes there how it was called. In place of
 * clang it reads the settings from its input and writes a slice that holds them as a C string, and
 * in place of lipo a universal module of the slices. As clang does, it also writes a piece to its
 * TMPDIR. Then it ends, fails quoting what it read, or never ends and writes more pieces, as a
 * child of its own does. Those two end by themselves only once the test's process is gone: a test
 * run that was cut off can't end them.
 */
export function xcrun(kept: string, then: Compiler): string {
  const file = join(kept, `xcrun-${then}.cjs`);
  const code = `#!${process.execPath}
const fs = require("node:fs");
const { basename, join } = require("node:path");
const args = process.argv.slice(2);
const temp = process.env.TMPDIR;
const compiled = (input) => {
  const settings = /^#define CLAWTRATE_CONNECTIONS (.*)$/m.exec(input);
  return Buffer.from("module\\0" + JSON.parse(settings[1]) + "\\0rest\\0");
};
const universal = (files) => {
  const slices = files.map((each) => fs.readFileSync(each));
  const header = Buffer.alloc(8 + 20 * slices.length);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  let offset = header.length;
  slices.forEach((slice, index) => {
    const at = 8 + 20 * index;
    header.writeUInt32BE(basename(files[index]) === "arm64" ? 0x0100000c : 0x01000007, at);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(slice.length, at + 12);
    offset += slice.length;
  });
  return Buffer.concat([header, ...slices]);
};
let input = "";
process.stdin.setEncoding("utf8").on("data", (text) => (input += text)).on("end", () => {
  const named = Object.keys(process.env).filter((name) => name.startsWith("CLAWTRATE_RELEASE_GOOGLE"));
  const mode = fs.statSync(temp).mode & 0o777;
  fs.appendFileSync(${JSON.stringify(join(kept, "calls"))}, JSON.stringify({ args, input, temp, mode, named }) + "\\n");
  fs.writeFileSync(args.at(-1), args[0] === "lipo" ? universal(args.slice(2, 4)) : compiled(input));
  fs.writeFileSync(join(temp, "piece.o"), input);
  if (${JSON.stringify(then)} === "fails") {
    console.error("error: " + input);
    console.log(input);
    process.exit(1);
  }
  if (${JSON.stringify(then)} === "hangs") {
    const whileTested = () => setInterval(() => {
      try { process.kill(${process.pid}, 0); } catch { process.exit(); }
    }, 1000);
    const more = 'let n = 0; setInterval(() => require("node:fs").writeFileSync(process.argv[1] + n++, process.argv[2]), 1); (' + whileTested + ')()';
    const child = require("node:child_process").spawn(process.execPath, ["-e", more, join(temp, "more"), input]);
    fs.writeFileSync(${JSON.stringify(join(kept, "pids"))}, process.pid + " " + child.pid);
    whileTested();
  }
});
`;
  writeFileSync(file, code, { mode: 0o755 });
  return file;
}

/** Each call of the stand-ins in `kept`, in order. */
export const calls = (kept: string): Call[] =>
  readFileSync(join(kept, "calls"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);
