import { describe, expect, it } from "vitest";
import type { Address } from "@solana/kit";
import { mirror } from "../src";
import { Writer } from "../src/bytes";
import idl from "../src/idl/ledger_mirror.json";

const disc = (name: string) => idl.events.find((e) => e.name === name)!.discriminator;
const line = (bytes: Uint8Array) => `Program data: ${btoa(String.fromCharCode(...bytes))}`;
const SOURCE = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" as Address;

describe("mirror events", () => {
  it("reads a proposal and its finalization from log lines", () => {
    const proposed = new Writer().bytes(disc("ResultProposed")).address(SOURCE).u8(0x59).i64(1_796_000_000).done();
    const finalized = new Writer().bytes(disc("ResultFinalized")).address(SOURCE).u8(0x59).bool(false).done();
    const events = mirror.mirrorEventsFromLogs(["Program log: Instruction: ProposeResult", line(proposed), line(finalized)]);
    expect(events).toEqual([
      { name: "ResultProposed", source: SOURCE, result: "Y", finalizesAt: 1_796_000_000 },
      { name: "ResultFinalized", source: SOURCE, result: "Y", byOracle: false },
    ]);
  });

  it("skips writes, other programs' data and truncated events", () => {
    const written = new Writer().bytes(disc("MirrorWritten")).address(SOURCE).u16(0).u16(8).done();
    const short = new Writer().bytes(disc("ResultProposed")).address(SOURCE).done();
    expect(mirror.mirrorEventsFromLogs([line(written), line(short), line(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))])).toEqual([]);
  });
});
