// The key check ends on every file, whatever is in it, and the engine's other work goes on
// meanwhile. Each case runs on a thread of its own that is stopped when it takes too long, so one
// that never ends fails here too.
import { Worker } from "node:worker_threads";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it, onTestFinished } from "vitest";
import { keyKindOf, workTogether } from "../src/key-files/index.ts";
import { keyBlock, madeUp, tarOf, zipOf, zipOfOne } from "./key-files-made-up.ts";

const MB = 1024 * 1024;
const kind = (path: string, content: string | Buffer) =>
  keyKindOf(path.split("/"), Buffer.from(content));

const CHECK = `
  const { parentPort, workerData } = require("node:worker_threads");
  import(workerData.module)
    .then(({ keyKindOf }) => keyKindOf([workerData.name], workerData.bytes))
    .then((kind) => parentPort.postMessage({ kind }));
`;

/** What the check says of a file, or "took too long". */
function kindInTime(name: string, content: string | Buffer, ms = 10_000): Promise<unknown> {
  const module = new URL("../src/key-files/index.ts", import.meta.url).href;
  const workerData = { module, name, bytes: Buffer.from(content) };
  const worker = new Worker(CHECK, { eval: true, execArgv: [], workerData });
  onTestFinished(async () => void (await worker.terminate()));
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => resolve("took too long"), ms);
    worker.once("message", ({ kind: found }: { kind: unknown }) => resolve(found));
    worker.once("error", reject);
    worker.once("exit", () => clearTimeout(late));
  });
}

const json = (value: unknown) => JSON.stringify(value);
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const text = (bytes: number) => Buffer.alloc(bytes, "row,1,2,3\n");

/** A zip archive of `count` files, each `whole`. */
const many = (count: number, whole: string | Buffer, end = "txt") =>
  zipOf(Object.fromEntries(Array.from({ length: count }, (_, at) => [`${at}.${end}`, whole])));

/** `file` in an archive in an archive, `times` over. */
const nested = (times: number, file: Buffer, name = "a.txt"): Buffer =>
  times === 0 ? file : nested(times - 1, zipOf({ [name]: file }), "a.zip");

describe("the key check ends on every file", () => {
  it.each<[what: string, name: string, make: () => string | Buffer, says: string | undefined]>([
    [
      "an archive with a size below nothing",
      "a.tar",
      () => tarOf([{ name: "docs", type: "5", size: "-1000" }]),
      "unreadable",
    ],
    ["an alphabet", "a.json", () => json({ secret: `${LETTERS}0123456789` }), "secret"],
    [
      "a long run of one letter",
      "a.json",
      () => json({ token: `${"A".repeat(56)}bc1d` }),
      "secret",
    ],
    ["a run of capitals", "a.json", () => json({ secret: LETTERS.repeat(400) }), undefined],
    ["a million letters", "a.json", () => json({ key: "abcdefgh".repeat(MB / 8) }), undefined],
    ["a million empty lines", "a.txt", () => `${"\n".repeat(MB)}x`, undefined],
    ["a line of spaces", "a.yml", () => `a: x${" ".repeat(200_000)}y\n`, undefined],
    ["a line of commas", "a.yml", () => `a: x${",".repeat(200_000)}y\n`, undefined],
    [
      "the start of a key, over and over",
      "a.txt",
      () => `${"-".repeat(5)}BEGIN PRIVATE KEY${"-".repeat(5)}`.repeat(75_000),
      undefined,
    ],
    ["empty lines, packed", "a.txt.gz", () => gzipSync("\n".repeat(300_000)), undefined],
    [
      "archives in an archive, full of files",
      "a.zip",
      () => many(10, many(1000, "Hi\n"), "zip"),
      "unreadable",
    ],
    [
      "archives in an archive, full of text",
      "a.zip",
      () => many(10, many(10, text(MB)), "zip"),
      "unreadable",
    ],
    [
      "an archive whose files are all the same bytes",
      "a.zip",
      () => zipOfOne(5000, 7 * MB),
      "unreadable",
    ],
    ["lists in lists", "a.json", () => "[".repeat(500_000) + "]".repeat(500_000), undefined],
  ])("#2112: %s", async (_what, name, make, says) => {
    expect(await kindInTime(name, make())).toBe(says);
  });

  it("#2112: a file it can't finish in its time is said to be one", async () => {
    const lines = "a: b\n".repeat(200);
    expect(await kind("a.yaml", lines)).toBeUndefined();
    // A clock on which each look takes a second.
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => now() + (ahead += 1000);
    onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
    expect(await kind("a.yaml", lines)).toBe("unreadable");
  });

  it("#2112: files kept together share a minute of work, and one that comes after it can't be checked", async () => {
    const lines = "a: b\n".repeat(200);
    const check = (left = workTogether()) => keyKindOf(["a.yaml"], Buffer.from(lines), left);
    // A clock on which a file takes a few seconds.
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => now() + (ahead += 5);
    onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
    const from = ahead;
    expect(await check()).toBeUndefined();
    const each = ahead - from;
    expect(each).toBeLessThan(10_000);
    const skill = workTogether();
    const says: unknown[] = [];
    while (says.at(-1) !== "unreadable" && says.length < 100) says.push(await check(skill));
    expect(says.slice(0, -1).every((kind) => kind === undefined)).toBe(true);
    expect(ahead - from - each).toBeGreaterThan(60_000);
    expect(says.length).toBeLessThan(100);
    // Nothing more is looked at for it, and another skill has a minute of its own.
    const spent = ahead;
    expect(await check(skill)).toBe("unreadable");
    expect(ahead).toBe(spent);
    expect(await check()).toBeUndefined();
  });

  it("#2112: a check that is stopped ends the next time it gives way, and never says the file holds no key", async () => {
    // A clock on which the check gives way after each step.
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => now() + (ahead += 10);
    onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
    const lines = Buffer.from("a: b\n".repeat(200));
    let asked = 0;
    const check = (at: number) =>
      keyKindOf(["a.yaml"], lines, workTogether(), () => (asked += 1) === at);
    expect(await check(2)).toBe("stopped");
    expect(asked).toBe(2);
    expect(await check(0)).toBeUndefined();
    expect(asked).toBeGreaterThan(4);
  });

  it("#2112: other work goes on while a large file is checked", async () => {
    let turns = 0;
    let done = false;
    const other = () => {
      turns += 1;
      if (!done) setImmediate(other);
    };
    setImmediate(other);
    expect(await kind("a.yaml", "a: b\n".repeat(200_000))).toBeUndefined();
    done = true;
    expect(turns).toBeGreaterThan(2);
  });

  const oneLine = (of: string, bytes: number) => Buffer.alloc(bytes, of);
  it.each<[what: string, name: string, make: () => Buffer]>([
    ["a table", "a.csv", () => oneLine("a,", 2 * MB)],
    ["a packed table", "a.csv.gz", () => gzipSync(oneLine("a,", 4 * MB))],
    ["a table with tabs", "a.tsv", () => oneLine("a\t", 2 * MB)],
    ["a table with a quote that never closes", "a.csv", () => oneLine('"a;', 3 * MB)],
    [
      "a table's one long row",
      "a.csv",
      () => Buffer.concat([Buffer.from("password,x\n"), oneLine("a,", 16 * MB)]),
    ],
    ["YAML", "a.yaml", () => oneLine("{a: bcdefg, ", 8 * MB)],
    ["packed YAML", "a.yaml.gz", () => gzipSync(oneLine("{a: bcdefg, ", 8 * MB))],
    [
      "a list of a program's options",
      "a.json",
      () => Buffer.from(json(Array(95_000).fill("--api-key=abcdefgh"))),
    ],
    ["a file that is no text", "a.bin.gz", () => gzipSync(oneLine("ab\0", 24 * MB))],
    ["a guide", "a.md", () => oneLine("a, b `c` ", 4 * MB)],
  ])(
    "#2112: other work goes on while %s is checked, all of it one line",
    async (_what, name, make) => {
      const bytes = make();
      let longest = 0;
      let last = performance.now();
      let done = false;
      const other = () => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
        if (!done) setImmediate(other);
      };
      const from = last;
      setImmediate(other);
      expect(await kind(name, bytes)).toBeUndefined();
      done = true;
      const end = performance.now();
      // A share of the time it takes, so it says the same on a slow machine.
      expect(Math.max(longest, end - last) / (end - from)).toBeLessThan(0.5);
    },
  );

  it.each(["zip", "tar"])(
    "#2112: other work goes on between the files of a %s archive",
    async (end) => {
      // Its last file can't be read, so none of them is looked at, only unpacked.
      const names = Array.from({ length: 100 }, (_, at) => `${at}.txt`);
      const zip = many(names.length, "Hi\n");
      zip.writeUInt16LE(1, zip.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 8);
      const tar = tarOf([...names.map((name) => ({ name })), { name: "a", size: "-1000" }]);
      // A clock on which each look takes a while.
      const now = performance.now.bind(performance);
      let ahead = 0;
      performance.now = () => now() + (ahead += 20);
      onTestFinished(() => void Reflect.deleteProperty(performance, "now"));
      let turns = 0;
      let done = false;
      const other = () => {
        turns += 1;
        if (!done) setImmediate(other);
      };
      setImmediate(other);
      expect(await kind(`a.${end}`, end === "zip" ? zip : tar)).toBe("unreadable");
      done = true;
      expect(turns).toBeGreaterThan(90);
    },
  );
});

describe("what is packed is checked up to a limit", () => {
  it("#2112: three archives in each other are opened, and a fourth is not", async () => {
    expect(await kind("a.zip", nested(3, Buffer.from("Hi\n")))).toBeUndefined();
    expect(await kind("a.zip", nested(3, Buffer.from(keyBlock())))).toBe("private-key");
    expect(await kind("a.zip", nested(4, Buffer.from("Hi\n")))).toBe("unreadable");
  });

  it("#2112: 32 MB of files are unpacked, all archives together, and no more", async () => {
    const one = { "a.csv": text(12 * MB) };
    expect(await kind("a.zip", zipOf(one))).toBeUndefined();
    expect(await kind("a.zip", zipOf({ ...one, "b.csv": text(21 * MB) }))).toBe("unreadable");
    const three = zipOf({ "a.zip": zipOf(one), "b.zip": zipOf(one), "c.zip": zipOf(one) });
    expect(await kind("a.zip", three)).toBe("unreadable");
    expect(await kind("a.csv.gz", gzipSync(text(33 * MB)))).toBe("unreadable");
  });

  it("#2112: a file that is larger packed than unpacked counts as large as it is packed", async () => {
    const inner = zipOfOne(1, 11 * MB);
    expect(await kind("a.zip", inner)).toBeUndefined();
    expect(await kind("a.zip", zipOf({ "a.zip": inner }))).toBeUndefined();
    // 22 MB as they come out of the archive, and as much again as each is unpacked.
    const two = zipOf({ "a.zip": inner, "b.zip": inner });
    expect(await kind("a.zip", two)).toBe("unreadable");
  });

  it("#2112: 5,000 files are unpacked, all archives together, and no more", async () => {
    const files = (count: number) => many(count, "Hi\n");
    expect(await kind("a.zip", files(5000))).toBeUndefined();
    expect(await kind("a.zip", files(5001))).toBe("unreadable");
    const two = zipOf({ "a.zip": files(2600), "b.zip": files(2600) });
    expect(await kind("a.zip", two)).toBe("unreadable");
    const entries = Array.from({ length: 5001 }, (_, at) => ({ name: `${at}.txt` }));
    expect(await kind("a.tar", tarOf(entries))).toBe("unreadable");
  });

  it("#2112: an archive of a kind it can't open is said to be one", async () => {
    const heads = {
      "a.7z": "377abcaf271c0004",
      "a.rar": "526172211a0701",
      "a.tar.xz": "fd377a585a0000",
      "a.tar.bz2": "425a683931415926535900",
      "a.Z": "1f9d9048",
      "a.lz4": "04224d1860",
    };
    for (const [name, head] of Object.entries(heads))
      expect(await kind(name, Buffer.from(head, "hex")), name).toBe("unreadable");
  });

  it("#2112: a file packed by zstd and one with a long name in a tar archive are read", async () => {
    const packed = zstdCompressSync(Buffer.from("password=Tr0ub4dor&3x\n"));
    expect(await kind("vars.txt.zst", packed)).toBe("secret");
    expect(await kind("notes.txt.zst", zstdCompressSync(Buffer.from("Hi\n")))).toBeUndefined();
    const name = `${"folder/".repeat(20)}id_ed25519`;
    const pax = ` path=${name}\n`;
    const size = pax.length + String(pax.length + 3).length;
    for (const [type, body] of [
      ["L", `${name}\0`],
      ["x", `${size}${pax}`],
    ] as const) {
      const long = tarOf([
        { name: "long", type, body },
        { name: name.slice(0, 100), body: `${madeUp(8)}\n` },
      ]);
      expect(await kind("a.tar", long), type).toBe("private-key");
    }
  });
});

describe("a key in a file that is no plain text", () => {
  it("#2112: a webhook's address is one", async () => {
    const slack = `https://hooks.slack.com/services/T${madeUp(8)}/B${madeUp(8)}/${madeUp(24)}`;
    const discord = `https://discord.com/api/webhooks/${"1234567890".repeat(2)}/${madeUp(68)}`;
    for (const address of [slack, discord])
      expect(await kind("notes.md", `Post to ${address} when done.\n`), address).toBe("secret");
  });

  it("#2112: two-byte text is read with either end first, with its mark and without", async () => {
    const little = Buffer.from("HOST=example.com\r\nDB_PASSWORD=Tr0ub4dor&3x\r\n", "utf16le");
    const big = Buffer.from(little).swap16();
    const marked = [Buffer.concat([Buffer.from([0xff, 0xfe]), little])];
    marked.push(Buffer.concat([Buffer.from([0xfe, 0xff]), big]));
    for (const bytes of [little, big, ...marked])
      expect(await kind("vars.txt", bytes)).toBe("secret");
    // Letters with no empty byte: only the mark says which end is first.
    const greek = Buffer.from(
      `\ufeff${"\u03b1\u03b2\u03b3".repeat(40)}\npassword=hunter22\n`,
      "utf16le",
    );
    for (const bytes of [greek, Buffer.from(greek).swap16()])
      expect(await kind("app.ini", bytes)).toBe("secret");
  });

  it("#2112: a program's own file with a sign-in in it is one", async () => {
    const start = Buffer.from([0, 0, 1, 2, 0x12]);
    const state = Buffer.concat([start, Buffer.from(`refresh_token\x12(${madeUp(48)}`), start]);
    expect(await kind("state.bin", state)).toBe("secret");
    expect(
      await kind("state.bin", Buffer.concat([start, Buffer.from(madeUp(48))])),
    ).toBeUndefined();
  });

  it("#2112: one in a folder of keys is one, and a picture there is not", async () => {
    const bytes = Buffer.from("0001020304050607", "hex");
    expect(await kind("keys/work.bin", bytes)).toBe("secret");
    expect(await kind("data/work.bin", bytes)).toBeUndefined();
    const picture = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), bytes]);
    expect(await kind("keys/work.dat", picture)).toBeUndefined();
  });

  it("#2112: an OpenPGP key is one, in either form", async () => {
    for (const head of ["945804", "9501d804", "c55804", "c5c05804"]) {
      const bytes = Buffer.from(`${head}65a1b2c3${"00".repeat(80)}`, "hex");
      expect(await kind("backup.bin", bytes), head).toBe("private-key");
    }
  });
});
