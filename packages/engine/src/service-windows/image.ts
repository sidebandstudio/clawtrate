// What writes the service's launcher on Windows as the bytes of a program (#2109), with no
// compiler: a small x64 assembler for the few instructions the launcher uses, and a writer for a
// 64-bit Windows program with no console around the code it makes. Every address the code uses is
// relative to the instruction that uses it, so the program runs wherever Windows loads it.

/** The x64 registers, by the number an instruction gives them. */
export const R = {
  rax: 0,
  rcx: 1,
  rdx: 2,
  rbx: 3,
  rsp: 4,
  rbp: 5,
  rsi: 6,
  rdi: 7,
  r8: 8,
  r9: 9,
  r10: 10,
  r11: 11,
  r12: 12,
  r13: 13,
  r14: 14,
  r15: 15,
} as const;
export type R = (typeof R)[keyof typeof R];

/** A place in memory: a register plus a register times a scale plus a number, or a symbol's. */
export type Mem =
  | { base: R; index?: R; scale?: 1 | 2 | 4 | 8; disp?: number }
  | { at: string; disp?: number };

/** A condition a jump tests, by the number its instruction gives it. */
export const Cc = { b: 2, ae: 3, e: 4, ne: 5, be: 6, a: 7, l: 12, ge: 13, le: 14, g: 15 } as const;
export type Cc = (typeof Cc)[keyof typeof Cc];

/** A 32-bit offset in the code that a symbol's address fills in once the program is laid out. */
interface Fixup {
  at: number;
  end: number;
  symbol: string;
  disp: number;
}

const isMem = (operand: R | Mem): operand is Mem => typeof operand === "object";
const fitsByte = (value: number) => value >= -128 && value <= 127;

/** The x64 code of a program, written one instruction at a time. */
export class Assembler {
  readonly #bytes: number[] = [];
  readonly #labels = new Map<string, number>();
  readonly #fixups: Fixup[] = [];
  #pending: Fixup[] = [];

  /** How many bytes of code there are so far. */
  get size(): number {
    return this.#bytes.length;
  }

  /** Names the place the next instruction starts at. */
  label(name: string): void {
    if (this.#labels.has(name)) throw new Error(`The label ${name} is named twice.`);
    this.#labels.set(name, this.#bytes.length);
  }

  #byte(...values: number[]): void {
    for (const value of values) this.#bytes.push(value & 0xff);
  }

  #int(value: number, size: 1 | 2 | 4): void {
    for (let i = 0; i < size; i++) this.#byte(value >> (8 * i));
  }

  /** The ModR/M byte, and what follows it, for `reg` and `rm`; gives REX's X and B bits. */
  #modrm(reg: number, rm: R | Mem): { rex: number; tail: () => void } {
    if (!isMem(rm)) {
      return { rex: rm >= 8 ? 1 : 0, tail: () => this.#byte(0xc0 | ((reg & 7) << 3) | (rm & 7)) };
    }
    if ("at" in rm) {
      return {
        rex: 0,
        tail: () => {
          this.#byte(0x05 | ((reg & 7) << 3));
          this.#pending.push({ at: this.#bytes.length, end: 0, symbol: rm.at, disp: rm.disp ?? 0 });
          this.#int(0, 4);
        },
      };
    }
    const { base, index, scale = 1, disp = 0 } = rm;
    if (index === R.rsp) throw new Error("rsp can't be an index.");
    const sib = index !== undefined || (base & 7) === 4;
    const mod = disp === 0 && (base & 7) !== 5 ? 0 : fitsByte(disp) ? 1 : 2;
    const rex = (index !== undefined && index >= 8 ? 2 : 0) | (base >= 8 ? 1 : 0);
    return {
      rex,
      tail: () => {
        this.#byte((mod << 6) | ((reg & 7) << 3) | (sib ? 4 : base & 7));
        if (sib) {
          const s = { 1: 0, 2: 1, 4: 2, 8: 3 }[scale];
          this.#byte((s << 6) | (((index ?? R.rsp) & 7) << 3) | (base & 7));
        }
        if (mod === 1) this.#int(disp, 1);
        if (mod === 2) this.#int(disp, 4);
      },
    };
  }

  /**
   * One instruction: its prefix, opcode, and `reg` and `rm` in its ModR/M byte, then `imm` of
   * `immSize` bytes. `w` makes it 64-bit.
   */
  #op(
    opcode: readonly number[],
    reg: number,
    rm: R | Mem,
    { w = false, imm, immSize = 0, word = false }: Op = {},
  ): void {
    const { rex, tail } = this.#modrm(reg, rm);
    if (word) this.#byte(0x66);
    const prefix = (w ? 8 : 0) | (reg >= 8 ? 4 : 0) | rex;
    if (prefix !== 0) this.#byte(0x40 | prefix);
    this.#byte(...opcode);
    tail();
    if (imm !== undefined) this.#int(imm, immSize as 1 | 2 | 4);
    for (const fixup of this.#pending) this.#fixups.push({ ...fixup, end: this.#bytes.length });
    this.#pending = [];
  }

  /** `mov dst, src`, register to register. */
  mov(dst: R, src: R, w = true): void {
    this.#op([0x89], src, dst, { w });
  }

  /** `mov reg, [mem]`. */
  load(reg: R, mem: Mem, w = true): void {
    this.#op([0x8b], reg, mem, { w });
  }

  /** `mov [mem], reg`. */
  store(mem: Mem, reg: R, w = true): void {
    this.#op([0x89], reg, mem, { w });
  }

  /** `mov [mem], ax` or `mov [mem], al`. */
  storeNarrow(mem: Mem, reg: R, size: 1 | 2): void {
    this.#op([size === 1 ? 0x88 : 0x89], reg, mem, { word: size === 2 });
  }

  /** `mov reg32, imm32`, which clears the register's top half. */
  set(reg: R, imm: number): void {
    if (reg >= 8) this.#byte(0x41);
    this.#byte(0xb8 + (reg & 7));
    this.#int(imm, 4);
  }

  /** `mov qword reg, imm32`, the number sign-extended. */
  setWide(reg: R, imm: number): void {
    this.#op([0xc7], 0, reg, { w: true, imm, immSize: 4 });
  }

  /** `mov [mem], imm` of `size` bytes (8 sign-extends a 32-bit number). */
  put(mem: Mem, imm: number, size: 2 | 4 | 8): void {
    this.#op([0xc7], 0, mem, {
      w: size === 8,
      word: size === 2,
      imm,
      immSize: size === 2 ? 2 : 4,
    });
  }

  /** `lea reg, [mem]`. */
  lea(reg: R, mem: Mem, w = true): void {
    this.#op([0x8d], reg, mem, { w });
  }

  /** `movzx reg32, word [mem]`. */
  loadWord(reg: R, mem: Mem): void {
    this.#op([0x0f, 0xb7], reg, mem);
  }

  /** One of add, or, and, sub, xor and cmp, by its number, with a number. */
  #group(n: number, rm: R | Mem, imm: number, w: boolean, word = false): void {
    if (fitsByte(imm)) this.#op([0x83], n, rm, { w, word, imm, immSize: 1 });
    else this.#op([0x81], n, rm, { w, word, imm, immSize: word ? 2 : 4 });
  }

  add(rm: R, imm: number, w = true): void {
    this.#group(0, rm, imm, w);
  }

  or(rm: R, imm: number, w = false): void {
    this.#group(1, rm, imm, w);
  }

  and(rm: R, imm: number, w = false): void {
    this.#group(4, rm, imm, w);
  }

  sub(rm: R, imm: number, w = true): void {
    this.#group(5, rm, imm, w);
  }

  cmp(rm: R | Mem, imm: number, size: 2 | 4 | 8 = 4): void {
    this.#group(7, rm, imm, size === 8, size === 2);
  }

  /** `op dst, src` of two registers: add, or, and, sub, xor or cmp. */
  alu(op: "add" | "or" | "and" | "sub" | "xor" | "cmp", dst: R, src: R, w = false): void {
    const code = { add: 0x01, or: 0x09, and: 0x21, sub: 0x29, xor: 0x31, cmp: 0x39 }[op];
    this.#op([code], src, dst, { w });
  }

  /** `test reg, reg`. */
  test(a: R, b: R, w = false): void {
    this.#op([0x85], b, a, { w });
  }

  /** `test reg32, imm32`. */
  testImm(reg: R, imm: number): void {
    this.#op([0xf7], 0, reg, { imm, immSize: 4 });
  }

  /** `shl reg32, cl` or `shr reg32, cl`. */
  shiftCl(op: "shl" | "shr", reg: R): void {
    this.#op([0xd3], op === "shl" ? 4 : 5, reg);
  }

  /** `shl reg, imm8` or `shr reg, imm8`. */
  shift(op: "shl" | "shr", reg: R, imm: number, w = false): void {
    this.#op([0xc1], op === "shl" ? 4 : 5, reg, { w, imm, immSize: 1 });
  }

  inc(reg: R, w = false): void {
    this.#op([0xff], 0, reg, { w });
  }

  dec(reg: R, w = false): void {
    this.#op([0xff], 1, reg, { w });
  }

  #rel(opcode: readonly number[], target: string): void {
    this.#byte(...opcode);
    this.#fixups.push({
      at: this.#bytes.length,
      end: this.#bytes.length + 4,
      symbol: target,
      disp: 0,
    });
    this.#int(0, 4);
  }

  jmp(target: string): void {
    this.#rel([0xe9], target);
  }

  j(cc: Cc, target: string): void {
    this.#rel([0x0f, 0x80 + cc], target);
  }

  /** `call label`, to code of the program's own. */
  call(target: string): void {
    this.#rel([0xe8], target);
  }

  /** `call [symbol]`, through the slot Windows fills with a function's address. */
  callAt(symbol: string): void {
    this.#op([0xff], 2, { at: symbol });
  }

  ret(): void {
    this.#byte(0xc3);
  }

  int3(): void {
    this.#byte(0xcc);
  }

  /**
   * The code, once the code starts at `codeRva` and each other symbol is at the RVA `symbols`
   * gives it; a label is a symbol of the code's own.
   */
  link(codeRva: number, symbols: ReadonlyMap<string, number>): Buffer {
    const code = Buffer.from(this.#bytes);
    for (const name of this.#labels.keys()) {
      if (symbols.has(name)) throw new Error(`${name} names both a label and a symbol.`);
    }
    for (const { at, end, symbol, disp } of this.#fixups) {
      const label = this.#labels.get(symbol);
      const rva = label !== undefined ? codeRva + label : symbols.get(symbol);
      if (rva === undefined) throw new Error(`Nothing is named ${symbol}.`);
      code.writeInt32LE(rva + disp - (codeRva + end), at);
    }
    return code;
  }
}

interface Op {
  w?: boolean;
  imm?: number;
  immSize?: number;
  word?: boolean;
}

/** What a program imports: each DLL's name, and the functions it takes from it. */
export type Imports = ReadonlyArray<{ dll: string; functions: readonly string[] }>;

/** Zero-filled memory the program has, each block by its name and size in bytes. */
export type Space = ReadonlyArray<{ name: string; size: number }>;

/** The strings a program's version resource gives, by name; and its product and file version. */
export interface Version {
  strings: ReadonlyArray<readonly [string, string]>;
  fixed: readonly [number, number, number, number];
}

const FILE_ALIGN = 0x200;
const SECTION_ALIGN = 0x1000;
const align = (value: number, to: number) => Math.ceil(value / to) * to;

/** `text` as UTF-16 with its terminating zero. */
const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/**
 * One block of a version resource: its length, its value's, whether that is text, its key, its
 * value and its children, each starting on a multiple of 4 bytes; no padding after the last.
 */
function versionBlock(key: string, value: Buffer, text: boolean, children: Buffer[]): Buffer {
  const pad = (bytes: number) => Buffer.alloc(align(bytes, 4) - bytes);
  const start = Buffer.concat([Buffer.alloc(6), wide(key)]);
  const parts = [start, pad(start.length), value];
  let length = align(start.length, 4) + value.length;
  for (const child of children) {
    const before = pad(length);
    parts.push(before, child);
    length += before.length + child.length;
  }
  const block = Buffer.concat(parts);
  block.writeUInt16LE(block.length, 0);
  block.writeUInt16LE(text ? value.length / 2 : value.length, 2);
  block.writeUInt16LE(text ? 1 : 0, 4);
  return block;
}

/** The VS_VERSIONINFO a version resource holds. */
function versionInfo({ strings, fixed }: Version): Buffer {
  const fixedInfo = Buffer.alloc(52);
  const ms = (fixed[0] << 16) | fixed[1];
  const ls = (fixed[2] << 16) | fixed[3];
  fixedInfo.writeUInt32LE(0xfeef04bd, 0);
  fixedInfo.writeUInt32LE(0x00010000, 4);
  fixedInfo.writeUInt32LE(ms >>> 0, 8);
  fixedInfo.writeUInt32LE(ls >>> 0, 12);
  fixedInfo.writeUInt32LE(ms >>> 0, 16);
  fixedInfo.writeUInt32LE(ls >>> 0, 20);
  fixedInfo.writeUInt32LE(0x3f, 24);
  fixedInfo.writeUInt32LE(0x00040004, 32);
  fixedInfo.writeUInt32LE(1, 36);
  const table = versionBlock(
    "040904B0",
    Buffer.alloc(0),
    true,
    strings.map(([name, value]) => versionBlock(name, wide(value), true, [])),
  );
  const translation = Buffer.alloc(4);
  translation.writeUInt32LE(0x04b00409, 0);
  return versionBlock("VS_VERSION_INFO", fixedInfo, false, [
    versionBlock("StringFileInfo", Buffer.alloc(0), true, [table]),
    versionBlock("VarFileInfo", Buffer.alloc(0), true, [
      versionBlock("Translation", translation, false, []),
    ]),
  ]);
}

/** The program's resources, starting at `rva`: its version resource alone. */
function resources(rva: number, version: Version): Buffer {
  const info = versionInfo(version);
  const dir = (id: number, to: number) => {
    const b = Buffer.alloc(24);
    b.writeUInt16LE(1, 14);
    b.writeUInt32LE(id, 16);
    b.writeUInt32LE(to, 20);
    return b;
  };
  // RT_VERSION, then its first resource, then that in English (United States).
  const tree = Buffer.concat([
    dir(16, 0x80000000 + 24),
    dir(1, 0x80000000 + 48),
    dir(0x409, 72),
    Buffer.alloc(16),
  ]);
  tree.writeUInt32LE(rva + 88, 72);
  tree.writeUInt32LE(info.length, 76);
  return Buffer.concat([tree, info]);
}

/** The program's import tables, starting at `rva`, and the RVA of each function's slot. */
function importTables(rva: number, imports: Imports) {
  const descriptors = 20 * (imports.length + 1);
  const thunks = imports.reduce((sum, { functions }) => sum + 8 * (functions.length + 1), 0);
  const lookupAt = align(descriptors, 8);
  const slotsAt = lookupAt + thunks;
  let namesAt = slotsAt + thunks;
  const names: Buffer[] = [];
  const nameRva = (bytes: Buffer) => {
    const at = rva + namesAt;
    names.push(bytes);
    namesAt += bytes.length;
    return at;
  };
  const head = Buffer.alloc(slotsAt + thunks);
  const slots = new Map<string, number>();
  let thunk = 0;
  imports.forEach(({ dll, functions }, i) => {
    head.writeUInt32LE(rva + lookupAt + thunk, 20 * i);
    head.writeUInt32LE(rva + slotsAt + thunk, 20 * i + 16);
    for (const name of functions) {
      const ascii = Buffer.from(`\0\0${name}\0`, "latin1");
      const hint = nameRva(
        ascii.length % 2 === 1 ? Buffer.concat([ascii, Buffer.alloc(1)]) : ascii,
      );
      head.writeBigUInt64LE(BigInt(hint), lookupAt + thunk);
      head.writeBigUInt64LE(BigInt(hint), slotsAt + thunk);
      slots.set(name, rva + slotsAt + thunk);
      thunk += 8;
    }
    thunk += 8;
    const dllName = Buffer.from(`${dll}\0`, "latin1");
    head.writeUInt32LE(
      nameRva(dllName.length % 2 === 1 ? Buffer.concat([dllName, Buffer.alloc(1)]) : dllName),
      20 * i + 12,
    );
  });
  return {
    bytes: Buffer.concat([head, ...names]),
    slots,
    descriptors: { rva, size: descriptors },
    iat: { rva: rva + slotsAt, size: thunks },
  };
}

/** The checksum Windows keeps in a program's header, over its bytes with that field as zero. */
function checksum(image: Buffer, at: number): number {
  let sum = 0;
  for (let i = 0; i < image.length; i += 2) {
    if (i === at || i === at + 2) continue;
    sum += i + 1 < image.length ? image.readUInt16LE(i) : image[i]!;
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  return (sum + image.length) >>> 0;
}

/** Where the PE header starts, which the DOS header names at 0x3c. */
const PE_AT = 0x80;

/** The DOS header and the stub every Windows program starts with. */
const DOS = Buffer.concat([
  Buffer.from(
    "4d5a90000300000004000000ffff0000b800000000000000400000000000000000000000000000000000000000000000000000000000000000000000800000000e1fba0e00b409cd21b8014ccd21",
    "hex",
  ),
  Buffer.from("This program cannot be run in DOS mode.\r\r\n$", "latin1"),
]);

/**
 * A 64-bit Windows program with no console: `code` (which takes its symbols' RVAs) as its only
 * code, starting at its first byte, the imports, zero-filled space, and a version resource.
 */
export function program(code: Assembler, imports: Imports, space: Space, version: Version): Buffer {
  const headerSize = align(PE_AT + 4 + 20 + 240 + 40 * 5, FILE_ALIGN);
  const textRva = SECTION_ALIGN;
  const idataRva = textRva + align(code.size, SECTION_ALIGN);
  const tables = importTables(idataRva, imports);
  const rsrcRva = idataRva + align(tables.bytes.length, SECTION_ALIGN);
  const rsrc = resources(rsrcRva, version);
  // One block of base relocations with nothing in it: the program can move, and nothing in it
  // changes when it does.
  const relocRva = rsrcRva + align(rsrc.length, SECTION_ALIGN);
  const reloc = Buffer.alloc(12);
  reloc.writeUInt32LE(textRva, 0);
  reloc.writeUInt32LE(12, 4);
  const bssRva = relocRva + SECTION_ALIGN;
  const symbols = new Map(tables.slots);
  let bssSize = 0;
  for (const { name, size: bytes } of space) {
    symbols.set(name, bssRva + bssSize);
    bssSize = align(bssSize + bytes, 16);
    symbols.set(`${name}.end`, bssRva + bssSize);
  }
  const text = code.link(textRva, symbols);
  const sections = [
    { name: ".text", rva: textRva, data: text, flags: 0x60000020 },
    { name: ".idata", rva: idataRva, data: tables.bytes, flags: 0xc0000040 },
    { name: ".rsrc", rva: rsrcRva, data: rsrc, flags: 0x40000040 },
    { name: ".reloc", rva: relocRva, data: reloc, flags: 0x42000040 },
    { name: ".bss", rva: bssRva, data: Buffer.alloc(0), virtual: bssSize, flags: 0xc0000080 },
  ];
  const imageSize = bssRva + align(bssSize, SECTION_ALIGN);
  const head = Buffer.alloc(headerSize);
  DOS.copy(head);
  let at = PE_AT;
  head.write("PE\0\0", at, "latin1");
  at += 4;
  // COFF: x64, five sections, the optional header's size, an executable that takes large addresses.
  head.writeUInt16LE(0x8664, at);
  head.writeUInt16LE(sections.length, at + 2);
  head.writeUInt16LE(240, at + 16);
  head.writeUInt16LE(0x0022, at + 18);
  at += 20;
  const optional = at;
  head.writeUInt16LE(0x20b, at);
  head.writeUInt8(14, at + 2);
  const raw = (data: Buffer) => align(data.length, FILE_ALIGN);
  head.writeUInt32LE(raw(text), at + 4);
  head.writeUInt32LE(raw(tables.bytes) + raw(rsrc) + raw(reloc), at + 8);
  head.writeUInt32LE(align(bssSize, FILE_ALIGN), at + 12);
  head.writeUInt32LE(textRva, at + 16);
  head.writeUInt32LE(textRva, at + 20);
  head.writeBigUInt64LE(0x140000000n, at + 24);
  head.writeUInt32LE(SECTION_ALIGN, at + 32);
  head.writeUInt32LE(FILE_ALIGN, at + 36);
  head.writeUInt16LE(6, at + 40);
  head.writeUInt16LE(6, at + 48);
  head.writeUInt32LE(imageSize, at + 56);
  head.writeUInt32LE(headerSize, at + 60);
  // No console; it may move, its data never runs, and it knows terminal sessions.
  head.writeUInt16LE(2, at + 68);
  head.writeUInt16LE(0x8160, at + 70);
  head.writeBigUInt64LE(0x100000n, at + 72);
  head.writeBigUInt64LE(0x1000n, at + 80);
  head.writeBigUInt64LE(0x100000n, at + 88);
  head.writeBigUInt64LE(0x1000n, at + 96);
  head.writeUInt32LE(16, at + 108);
  const directory = (index: number, rva: number, bytes: number) => {
    head.writeUInt32LE(rva, at + 112 + 8 * index);
    head.writeUInt32LE(bytes, at + 116 + 8 * index);
  };
  directory(1, tables.descriptors.rva, tables.descriptors.size);
  directory(2, rsrcRva, rsrc.length);
  directory(5, relocRva, reloc.length);
  directory(12, tables.iat.rva, tables.iat.size);
  at += 240;
  let file = headerSize;
  const bodies: Buffer[] = [];
  for (const section of sections) {
    head.write(section.name, at, "latin1");
    head.writeUInt32LE(section.virtual ?? section.data.length, at + 8);
    head.writeUInt32LE(section.rva, at + 12);
    head.writeUInt32LE(raw(section.data), at + 16);
    head.writeUInt32LE(section.data.length === 0 ? 0 : file, at + 20);
    head.writeUInt32LE(section.flags >>> 0, at + 36);
    if (section.data.length > 0) {
      const body = Buffer.alloc(raw(section.data));
      section.data.copy(body);
      bodies.push(body);
      file += body.length;
    }
    at += 40;
  }
  const image = Buffer.concat([head, ...bodies]);
  image.writeUInt32LE(checksum(image, optional + 64), optional + 64);
  return image;
}
