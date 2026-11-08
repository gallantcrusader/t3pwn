/**
 * Deterministic header-only binary triage (no execution): classifies ELF/PE/Mach-O
 * with arch/bits/endianness and advisory mitigation flags. Total parser, never throws.
 * Ported in spirit from 0's `triage_binary` (0sec-labs/0, MIT OR Apache-2.0).
 */

export type BinaryFormat = "elf" | "pe" | "macho" | "macho-fat" | "unknown";
export type Endianness = "little" | "big";
export type Relro = "none" | "partial" | "full";

export interface BinaryMitigations {
  /** Non-executable stack / DEP. null when the header carries no signal. */
  readonly nx: boolean | null;
  /** Position-independent / ASLR-ready image. */
  readonly pie: boolean | null;
  /** ELF read-only relocations; null for formats without the concept. */
  readonly relro: Relro | null;
  /** Best-effort: a stack-guard symbol appears in the image. */
  readonly stackCanary: boolean | null;
  /** Authenticode (PE) or a code-signature load command (Mach-O). */
  readonly signed: boolean | null;
}

export interface BinaryTriageResult {
  readonly format: BinaryFormat;
  readonly bits: 32 | 64 | null;
  readonly endianness: Endianness | null;
  readonly arch: string | null;
  readonly type: string | null;
  readonly mitigations: BinaryMitigations;
  /** Advisory caveats and sub-architectures (for fat binaries). */
  readonly notes: ReadonlyArray<string>;
}

const UNKNOWN_MITIGATIONS: BinaryMitigations = {
  nx: null,
  pie: null,
  relro: null,
  stackCanary: null,
  signed: null,
};

const unknownResult = (notes: ReadonlyArray<string> = []): BinaryTriageResult => ({
  format: "unknown",
  bits: null,
  endianness: null,
  arch: null,
  type: null,
  mitigations: UNKNOWN_MITIGATIONS,
  notes,
});

/** Bounds-checked little/big-endian reader; every accessor returns undefined past the end. */
class Reader {
  readonly #view: DataView;
  readonly #length: number;
  little = true;
  constructor(bytes: Uint8Array) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.#length = bytes.byteLength;
  }
  u8(offset: number): number | undefined {
    return offset < 0 || offset + 1 > this.#length ? undefined : this.#view.getUint8(offset);
  }
  u16(offset: number): number | undefined {
    return offset < 0 || offset + 2 > this.#length
      ? undefined
      : this.#view.getUint16(offset, this.little);
  }
  u32(offset: number): number | undefined {
    return offset < 0 || offset + 4 > this.#length
      ? undefined
      : this.#view.getUint32(offset, this.little);
  }
  u64(offset: number): number | undefined {
    if (offset < 0 || offset + 8 > this.#length) return undefined;
    return Number(this.#view.getBigUint64(offset, this.little));
  }
}

/** True when the ASCII needle occurs in the bytes (used for best-effort symbol scans). */
function containsAscii(bytes: Uint8Array, needle: string): boolean {
  const target = needle.length;
  if (target === 0 || bytes.byteLength < target) return false;
  const first = needle.charCodeAt(0);
  for (let i = 0; i + target <= bytes.byteLength; i++) {
    if (bytes[i] !== first) continue;
    let match = true;
    for (let j = 1; j < target; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

const ELF_MACHINES: Readonly<Record<number, string>> = {
  2: "sparc",
  3: "x86",
  8: "mips",
  20: "ppc",
  21: "ppc64",
  40: "arm",
  62: "x86-64",
  183: "arm64",
  243: "riscv",
};

const ELF_TYPES: Readonly<Record<number, string>> = {
  1: "relocatable",
  2: "executable",
  3: "shared-object",
  4: "core",
};

const PE_MACHINES: Readonly<Record<number, string>> = {
  0x014c: "x86",
  0x0200: "ia64",
  0x8664: "x86-64",
  0x01c0: "arm",
  0x01c4: "armnt",
  0xaa64: "arm64",
  0x5064: "riscv32",
  0x5128: "riscv64",
};

const MACHO_CPUS: Readonly<Record<number, string>> = {
  7: "x86",
  0x01000007: "x86-64",
  12: "arm",
  0x0100000c: "arm64",
  18: "ppc",
  0x01000012: "ppc64",
};

function triageElf(bytes: Uint8Array, reader: Reader): BinaryTriageResult {
  const notes: string[] = [];
  const eiClass = reader.u8(4);
  const eiData = reader.u8(5);
  const bits = eiClass === 2 ? 64 : eiClass === 1 ? 32 : null;
  const endianness: Endianness | null = eiData === 2 ? "big" : eiData === 1 ? "little" : null;
  reader.little = endianness !== "big";
  const is64 = bits === 64;

  const eType = reader.u16(16);
  const eMachine = reader.u16(18);
  const arch =
    eMachine === undefined
      ? null
      : (ELF_MACHINES[eMachine] ?? `unknown (0x${eMachine.toString(16)})`);

  const phoff = is64 ? reader.u64(32) : reader.u32(28);
  const phentsize = reader.u16(is64 ? 54 : 42);
  const phnum = reader.u16(is64 ? 56 : 44);

  let nx: boolean | null = null;
  let hasInterp = false;
  let relro: Relro = "none";
  let hasRelro = false;
  let dynOffset: number | undefined;
  let dynSize = 0;

  const PT_INTERP = 3;
  const PT_DYNAMIC = 2;
  const PT_GNU_STACK = 0x6474e551;
  const PT_GNU_RELRO = 0x6474e552;
  const PF_X = 1;

  if (phoff !== undefined && phentsize !== undefined && phnum !== undefined && phnum <= 1024) {
    for (let i = 0; i < phnum; i++) {
      const base = phoff + i * phentsize;
      const pType = reader.u32(base);
      if (pType === undefined) break;
      const pFlags = is64 ? reader.u32(base + 4) : reader.u32(base + 24);
      if (pType === PT_GNU_STACK && pFlags !== undefined) nx = (pFlags & PF_X) === 0;
      if (pType === PT_INTERP) hasInterp = true;
      if (pType === PT_GNU_RELRO) hasRelro = true;
      if (pType === PT_DYNAMIC) {
        dynOffset = is64 ? reader.u64(base + 8) : reader.u32(base + 4);
        dynSize = (is64 ? reader.u64(base + 32) : reader.u32(base + 16)) ?? 0;
      }
    }
  }

  if (hasRelro) {
    relro = "partial";
    if (dynOffset !== undefined) {
      const entrySize = is64 ? 16 : 8;
      const DT_BIND_NOW = 24;
      const DT_FLAGS = 30;
      const DT_FLAGS_1 = 0x6ffffffb;
      const DF_BIND_NOW = 0x8;
      const DF_1_NOW = 0x1;
      const count = Math.min(Math.floor(dynSize / entrySize) || 2048, 2048);
      for (let i = 0; i < count; i++) {
        const base = dynOffset + i * entrySize;
        const tag = is64 ? reader.u64(base) : reader.u32(base);
        const val = is64 ? reader.u64(base + 8) : reader.u32(base + 4);
        if (tag === undefined) break;
        if (tag === 0) break; // DT_NULL terminates
        if (tag === DT_BIND_NOW) relro = "full";
        if (tag === DT_FLAGS && val !== undefined && (val & DF_BIND_NOW) !== 0) relro = "full";
        if (tag === DT_FLAGS_1 && val !== undefined && (val & DF_1_NOW) !== 0) relro = "full";
      }
    }
  }

  if (nx === null) notes.push("No PT_GNU_STACK segment; NX status is unknown.");
  notes.push("Mitigation flags are header heuristics, not a guarantee.");

  const pie = eType === 3 ? hasInterp : eType === 2 ? false : null;
  const type =
    eType === 3
      ? hasInterp
        ? "pie-executable"
        : "shared-object"
      : eType === undefined
        ? null
        : (ELF_TYPES[eType] ?? `unknown (${eType})`);

  return {
    format: "elf",
    bits,
    endianness,
    arch,
    type,
    mitigations: {
      nx,
      pie,
      relro,
      stackCanary: containsAscii(bytes, "__stack_chk_fail"),
      signed: null,
    },
    notes,
  };
}

function triagePe(bytes: Uint8Array, reader: Reader): BinaryTriageResult {
  reader.little = true;
  const peOff = reader.u32(0x3c);
  if (peOff === undefined || reader.u32(peOff) !== 0x00004550) {
    return { ...unknownResult(["MZ header without a valid PE signature (likely a DOS stub)."]) };
  }
  const machine = reader.u16(peOff + 4);
  const characteristics = reader.u16(peOff + 22);
  const optOff = peOff + 24;
  const magic = reader.u16(optOff);
  const bits = magic === 0x20b ? 64 : magic === 0x10b ? 32 : null;
  const arch =
    machine === undefined ? null : (PE_MACHINES[machine] ?? `unknown (0x${machine.toString(16)})`);
  const type =
    characteristics !== undefined && (characteristics & 0x2000) !== 0 ? "dll" : "executable";

  const dllChars = reader.u16(optOff + 70);
  const nx = dllChars === undefined ? null : (dllChars & 0x0100) !== 0;
  const pie = dllChars === undefined ? null : (dllChars & 0x0040) !== 0;

  const dataDirStart = optOff + (magic === 0x20b ? 112 : 96);
  const certSize = reader.u32(dataDirStart + 4 * 8 + 4);
  const signed = certSize === undefined ? null : certSize > 0;

  return {
    format: "pe",
    bits,
    endianness: "little",
    arch,
    type,
    mitigations: {
      nx,
      pie,
      relro: null,
      stackCanary: containsAscii(bytes, "__security_cookie"),
      signed,
    },
    notes: ["Mitigation flags are header heuristics, not a guarantee."],
  };
}

const MACHO_TYPES: Readonly<Record<number, string>> = {
  1: "object",
  2: "executable",
  6: "dylib",
  8: "bundle",
};

function triageMachoThin(
  bytes: Uint8Array,
  reader: Reader,
  is64: boolean,
  big: boolean,
): BinaryTriageResult {
  reader.little = !big;
  const cpuType = reader.u32(4);
  const fileType = reader.u32(12);
  const ncmds = reader.u32(16);
  const flags = reader.u32(is64 ? 24 : 24);
  const MH_PIE = 0x200000;
  const MH_ALLOW_STACK_EXECUTION = 0x20000;

  let signed = false;
  const LC_CODE_SIGNATURE = 0x1d;
  const firstCmd = is64 ? 32 : 28;
  let cursor = firstCmd;
  const commandCount = ncmds === undefined ? 0 : Math.min(ncmds, 4096);
  for (let i = 0; i < commandCount; i++) {
    const cmd = reader.u32(cursor);
    const cmdSize = reader.u32(cursor + 4);
    if (cmd === undefined || cmdSize === undefined || cmdSize === 0) break;
    if (cmd === LC_CODE_SIGNATURE) signed = true;
    cursor += cmdSize;
  }

  return {
    format: "macho",
    bits: is64 ? 64 : 32,
    endianness: big ? "big" : "little",
    arch:
      cpuType === undefined ? null : (MACHO_CPUS[cpuType] ?? `unknown (0x${cpuType.toString(16)})`),
    type: fileType === undefined ? null : (MACHO_TYPES[fileType] ?? `unknown (${fileType})`),
    mitigations: {
      nx: flags === undefined ? null : (flags & MH_ALLOW_STACK_EXECUTION) === 0,
      pie: flags === undefined ? null : (flags & MH_PIE) !== 0,
      relro: null,
      stackCanary: containsAscii(bytes, "__stack_chk_fail"),
      signed,
    },
    notes: ["Mitigation flags are header heuristics, not a guarantee."],
  };
}

/** Classify a file from its leading bytes. Never throws. */
export function binaryTriage(bytes: Uint8Array): BinaryTriageResult {
  if (bytes.byteLength < 4) return unknownResult(["Input too short to carry a magic number."]);
  const reader = new Reader(bytes);
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];

  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return triageElf(bytes, reader);
  if (b0 === 0x4d && b1 === 0x5a) return triagePe(bytes, reader);

  const magicLe = reader.u32(0);
  if (magicLe === 0xfeedface) return triageMachoThin(bytes, reader, false, false);
  if (magicLe === 0xfeedfacf) return triageMachoThin(bytes, reader, true, false);
  if (magicLe === 0xcefaedfe) return triageMachoThin(bytes, reader, false, true);
  if (magicLe === 0xcffaedfe) return triageMachoThin(bytes, reader, true, true);
  if (magicLe === 0xcafebabe || magicLe === 0xbebafeca) {
    reader.little = false;
    const nfat = reader.u32(4) ?? 0;
    const arches: string[] = [];
    for (let i = 0; i < Math.min(nfat, 32); i++) {
      const cpuType = reader.u32(8 + i * 20);
      if (cpuType === undefined) break;
      arches.push(MACHO_CPUS[cpuType] ?? `unknown (0x${cpuType.toString(16)})`);
    }
    return {
      format: "macho-fat",
      bits: null,
      endianness: null,
      arch: arches.length > 0 ? arches.join(", ") : null,
      type: "universal",
      mitigations: UNKNOWN_MITIGATIONS,
      notes: ["Universal binary; triage each slice separately for mitigations."],
    };
  }

  return unknownResult(["Unrecognized magic number."]);
}
