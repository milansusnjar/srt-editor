import { describe, expect, it } from "vitest";
import { keysToEvict, PreparedVideoCacheEntry } from "./videoPrepCache";

const MB = 1024 * 1024;

function entry(key: string, blobSize: number, createdAt: number): PreparedVideoCacheEntry {
  return { key, name: key, blobSize, mode: "audio", createdAt };
}

describe("keysToEvict", () => {
  it("evicts nothing while under the total cap", () => {
    const entries = [entry("a", 100 * MB, 1), entry("b", 100 * MB, 2)];
    expect(keysToEvict(entries, "c", 100 * MB)).toEqual([]);
  });

  it("evicts oldest entries first until the incoming blob fits", () => {
    const entries = [
      entry("newest", 200 * MB, 3),
      entry("oldest", 200 * MB, 1),
      entry("middle", 200 * MB, 2),
    ];
    expect(keysToEvict(entries, "incoming", 200 * MB)).toEqual(["oldest"]);
    expect(keysToEvict(entries, "incoming", 400 * MB)).toEqual(["oldest", "middle"]);
  });

  it("does not count an existing entry being overwritten", () => {
    const entries = [entry("a", 200 * MB, 1), entry("b", 200 * MB, 2)];
    expect(keysToEvict(entries, "a", 200 * MB)).toEqual([]);
  });
});
