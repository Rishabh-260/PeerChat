import { describe, expect, it } from "vitest";
import { decodeChunks, encodeBytes } from "./transfer";

describe("WebRTC file chunk encoding", () => {
  it("round trips arbitrary binary bytes", () => {
    const original = new Uint8Array([0, 1, 2, 127, 128, 255]);
    expect([...decodeChunks([encodeBytes(original)])]).toEqual([...original]);
  });

  it("reassembles base64 chunks in order", () => {
    const parts = [new Uint8Array([1, 2]), new Uint8Array([3, 4])].map(encodeBytes);
    expect([...decodeChunks(parts)]).toEqual([1, 2, 3, 4]);
  });
});
