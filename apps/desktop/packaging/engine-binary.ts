// What `pnpm engine:package` reads from the binaries it ships, without readelf or otool, which the
// computers it runs on may lack: an ELF file's machine and dynamic section, and a Mach-O file's
// oldest macOS. Each reader looks only at the headers and the one table it needs, checks every
// offset against the file's length before it reads there, and throws an Error whose message
// finishes a sentence about the file ("… is not an ELF file").

/** The ELF machines (`e_machine`) of the Linux targets. */
export const EM_X86_64 = 62;
export const EM_AARCH64 = 183;

/** What an ELF file's dynamic section says. */
export interface ElfDynamic {
  machine: number;
  /** Each `DT_NEEDED` library, in order. */
  needed: string[];
  /** `DT_RUNPATH`, or null when there is none. */
  runpath: string | null;
}

const PT_LOAD = 1;
const PT_DYNAMIC = 2;
const DT_NULL = 0n;
const DT_NEEDED = 1n;
const DT_STRTAB = 5n;
const DT_STRSZ = 10n;
const DT_RUNPATH = 29n;
/** More than any real binary has; past these the file is refused rather than walked. */
const MAX_PROGRAM_HEADERS = 256;
const MAX_DYNAMIC_ENTRIES = 4096;

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function safe(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("has an offset past any file");
  return Number(value);
}

/** The ELF file's machine and dynamic section; 64-bit little-endian only, as every target is. */
export function readElf(bytes: Uint8Array): ElfDynamic {
  if (bytes.length < 64 || Buffer.from(bytes.subarray(0, 4)).toString("latin1") !== "\x7fELF")
    throw new Error("is not an ELF file");
  if (bytes[4] !== 2 || bytes[5] !== 1) throw new Error("is not a 64-bit little-endian ELF file");
  const view = viewOf(bytes);
  const machine = view.getUint16(18, true);
  const phoff = safe(view.getBigUint64(32, true));
  const phentsize = view.getUint16(54, true);
  const phnum = view.getUint16(56, true);
  if (phentsize < 56 || phnum > MAX_PROGRAM_HEADERS || phoff + phnum * phentsize > bytes.length)
    throw new Error("has program headers outside the file");

  const loads: Array<{ offset: number; vaddr: number; size: number }> = [];
  let dynamic: { offset: number; size: number } | null = null;
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    const type = view.getUint32(at, true);
    if (type !== PT_LOAD && type !== PT_DYNAMIC) continue;
    const offset = safe(view.getBigUint64(at + 8, true));
    const size = safe(view.getBigUint64(at + 32, true));
    if (type === PT_LOAD)
      loads.push({ offset, vaddr: safe(view.getBigUint64(at + 16, true)), size });
    else dynamic = { offset, size };
  }
  if (!dynamic) return { machine, needed: [], runpath: null };
  if (dynamic.offset + dynamic.size > bytes.length)
    throw new Error("has a dynamic section outside the file");

  let strtab: bigint | null = null;
  let strsz: bigint | null = null;
  const neededAt: bigint[] = [];
  let runpathAt: bigint | null = null;
  const count = Math.min(Math.floor(dynamic.size / 16), MAX_DYNAMIC_ENTRIES);
  for (let i = 0; i < count; i++) {
    const at = dynamic.offset + i * 16;
    const tag = view.getBigInt64(at, true);
    const value = view.getBigUint64(at + 8, true);
    if (tag === DT_NULL) break;
    if (tag === DT_NEEDED) neededAt.push(value);
    else if (tag === DT_RUNPATH) runpathAt = value;
    else if (tag === DT_STRTAB) strtab = value;
    else if (tag === DT_STRSZ) strsz = value;
  }
  if (!neededAt.length && runpathAt === null) return { machine, needed: [], runpath: null };
  if (strtab === null || strsz === null) throw new Error("has a dynamic section with no strings");

  // The string table is named by its address once loaded: the segment that holds it gives its
  // place in the file.
  const address = safe(strtab);
  const length = safe(strsz);
  const segment = loads.find(
    ({ vaddr, size }) => address >= vaddr && address + length <= vaddr + size,
  );
  if (!segment) throw new Error("has its dynamic strings outside every segment");
  const base = segment.offset + (address - segment.vaddr);
  if (base + length > bytes.length) throw new Error("has its dynamic strings outside the file");
  const table = bytes.subarray(base, base + length);
  const string = (at: bigint) => {
    const start = at < strsz! ? Number(at) : -1;
    const end = start === -1 ? -1 : table.indexOf(0, start);
    if (end === -1) throw new Error("has a dynamic string outside its string table");
    return Buffer.from(table.subarray(start, end)).toString("utf8");
  };
  return {
    machine,
    needed: neededAt.map(string),
    runpath: runpathAt === null ? null : string(runpathAt),
  };
}

/** A macOS version as a Mach-O load command packs it. */
export interface MacVersion {
  major: number;
  minor: number;
  patch: number;
}

const MH_MAGIC_64 = 0xfeedfacf;
/** A fat (universal) file's magic, read big-endian: 32-bit and 64-bit offsets. */
const FAT_MAGIC = new Set([0xcafebabe, 0xcafebabf]);
export const LC_BUILD_VERSION = 0x32;
const MAX_LOAD_COMMANDS = 4096;

/**
 * The oldest macOS a thin 64-bit little-endian Mach-O file runs on: `minos` of its
 * `LC_BUILD_VERSION`, a uint32 packed as `xxxx.yy.zz`. A fat file, any other kind of file, or one
 * with no `LC_BUILD_VERSION` is refused.
 */
export function machOMinos(bytes: Uint8Array): MacVersion {
  if (bytes.length < 32) throw new Error("is too short to be a Mach-O file");
  const view = viewOf(bytes);
  if (FAT_MAGIC.has(view.getUint32(0, false)))
    throw new Error("is a fat Mach-O file, not a thin one");
  if (view.getUint32(0, true) !== MH_MAGIC_64)
    throw new Error("is not a thin 64-bit little-endian Mach-O file");
  const ncmds = view.getUint32(16, true);
  const end = 32 + view.getUint32(20, true);
  if (ncmds > MAX_LOAD_COMMANDS || end > bytes.length)
    throw new Error("has load commands outside the file");
  for (let i = 0, at = 32; i < ncmds; i++) {
    if (at + 8 > end) throw new Error("has load commands outside the file");
    const cmd = view.getUint32(at, true);
    const size = view.getUint32(at + 4, true);
    if (size < 8 || at + size > end) throw new Error("has load commands outside the file");
    if (cmd === LC_BUILD_VERSION) {
      if (size < 24) throw new Error("has an LC_BUILD_VERSION too short to read");
      const minos = view.getUint32(at + 12, true);
      return { major: minos >>> 16, minor: (minos >>> 8) & 0xff, patch: minos & 0xff };
    }
    at += size;
  }
  throw new Error("has no LC_BUILD_VERSION load command");
}
