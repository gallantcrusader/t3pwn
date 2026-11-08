import { describe, expect, it } from "vite-plus/test";

import { binaryTriage } from "./binaryTriage.ts";

function buf(size: number): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(size);
  return { bytes, view: new DataView(bytes.buffer) };
}

function ascii(bytes: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
}

describe("binaryTriage ELF", () => {
  it("reads a 64-bit PIE executable with NX, full RELRO, and a stack canary", () => {
    const { bytes, view } = buf(360);
    bytes.set([0x7f, 0x45, 0x4c, 0x46], 0);
    bytes[4] = 2; // 64-bit
    bytes[5] = 1; // little-endian
    view.setUint16(16, 3, true); // e_type = DYN
    view.setUint16(18, 62, true); // e_machine = x86-64
    view.setBigUint64(32, 64n, true); // e_phoff
    view.setUint16(54, 56, true); // e_phentsize
    view.setUint16(56, 4, true); // e_phnum
    const ph = (i: number, type: number, flags: number, offset = 0, filesz = 0) => {
      const base = 64 + i * 56;
      view.setUint32(base, type, true);
      view.setUint32(base + 4, flags, true);
      view.setBigUint64(base + 8, BigInt(offset), true);
      view.setBigUint64(base + 32, BigInt(filesz), true);
    };
    ph(0, 3, 4); // PT_INTERP
    ph(1, 0x6474e551, 6); // PT_GNU_STACK, RW (no exec) => NX on
    ph(2, 0x6474e552, 4); // PT_GNU_RELRO
    ph(3, 2, 6, 288, 32); // PT_DYNAMIC at 288, 32 bytes
    view.setBigUint64(288, 30n, true); // DT_FLAGS
    view.setBigUint64(296, 0x8n, true); // DF_BIND_NOW => full RELRO
    view.setBigUint64(304, 0n, true); // DT_NULL
    ascii(bytes, 320, "__stack_chk_fail");

    const result = binaryTriage(bytes);
    expect(result).toEqual({
      format: "elf",
      bits: 64,
      endianness: "little",
      arch: "x86-64",
      type: "pie-executable",
      mitigations: { nx: true, pie: true, relro: "full", stackCanary: true, signed: null },
      notes: ["Mitigation flags are header heuristics, not a guarantee."],
    });
  });

  it("does not throw on a truncated ELF and reports what it can", () => {
    const bytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02]);
    const result = binaryTriage(bytes);
    expect(result.format).toBe("elf");
    expect(result.bits).toBe(64);
    expect(result.mitigations.nx).toBeNull();
  });
});

describe("binaryTriage PE", () => {
  it("reads a 64-bit executable with DEP, ASLR, and Authenticode", () => {
    const { bytes, view } = buf(300);
    const peOff = 64;
    bytes.set([0x4d, 0x5a], 0); // MZ
    view.setUint32(0x3c, peOff, true);
    bytes.set([0x50, 0x45, 0x00, 0x00], peOff); // "PE\0\0"
    view.setUint16(peOff + 4, 0x8664, true); // machine x86-64
    view.setUint16(peOff + 22, 0x0002, true); // characteristics: EXECUTABLE_IMAGE
    const optOff = peOff + 24;
    view.setUint16(optOff, 0x20b, true); // PE32+
    view.setUint16(optOff + 70, 0x0140, true); // DllCharacteristics: NX_COMPAT | DYNAMIC_BASE
    const dataDirStart = optOff + 112;
    view.setUint32(dataDirStart + 4 * 8 + 4, 128, true); // Security dir size > 0 => signed
    ascii(bytes, dataDirStart + 60, "__security_cookie");

    const result = binaryTriage(bytes);
    expect(result).toEqual({
      format: "pe",
      bits: 64,
      endianness: "little",
      arch: "x86-64",
      type: "executable",
      mitigations: { nx: true, pie: true, relro: null, stackCanary: true, signed: true },
      notes: ["Mitigation flags are header heuristics, not a guarantee."],
    });
  });

  it("rejects an MZ stub without a PE signature", () => {
    const { bytes, view } = buf(128);
    bytes.set([0x4d, 0x5a], 0);
    view.setUint32(0x3c, 64, true);
    expect(binaryTriage(bytes).format).toBe("unknown");
  });
});

describe("binaryTriage Mach-O", () => {
  it("reads a 64-bit PIE executable with a code signature", () => {
    const { bytes, view } = buf(80);
    bytes.set([0xcf, 0xfa, 0xed, 0xfe], 0); // MH_MAGIC_64 little-endian
    view.setUint32(4, 0x01000007, true); // cputype x86-64
    view.setUint32(12, 2, true); // filetype executable
    view.setUint32(16, 1, true); // ncmds
    view.setUint32(24, 0x200000, true); // MH_PIE
    view.setUint32(32, 0x1d, true); // LC_CODE_SIGNATURE
    view.setUint32(36, 16, true); // cmdsize

    const result = binaryTriage(bytes);
    expect(result.format).toBe("macho");
    expect(result.bits).toBe(64);
    expect(result.arch).toBe("x86-64");
    expect(result.type).toBe("executable");
    expect(result.mitigations).toEqual({
      nx: true,
      pie: true,
      relro: null,
      stackCanary: false,
      signed: true,
    });
  });

  it("classifies a universal (fat) binary and lists slices", () => {
    const { bytes, view } = buf(60);
    view.setUint32(0, 0xcafebabe, false); // FAT_MAGIC big-endian
    view.setUint32(4, 2, false); // nfat_arch
    view.setUint32(8, 0x01000007, false); // slice 0: x86-64
    view.setUint32(28, 0x0100000c, false); // slice 1: arm64
    const result = binaryTriage(bytes);
    expect(result.format).toBe("macho-fat");
    expect(result.arch).toBe("x86-64, arm64");
  });
});

describe("binaryTriage unknown", () => {
  it("returns unknown for unrecognized or tiny input", () => {
    expect(binaryTriage(new Uint8Array([1, 2, 3, 4])).format).toBe("unknown");
    expect(binaryTriage(new Uint8Array([1])).format).toBe("unknown");
  });
});
