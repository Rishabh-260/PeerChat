import { describe, expect, it } from "vitest";
import { attachmentRequestSchema, rtcEnvelopeSchema, signalingSchema } from "./index.js";

describe("shared realtime contracts", () => {
  it("accepts a bounded file chunk envelope", () => {
    expect(rtcEnvelopeSchema.safeParse({ type: "file-chunk", transferId: "t1", index: 0, data: "YWJj" }).success).toBe(true);
  });
  it("rejects signaling messages outside the declared event kinds", () => {
    expect(signalingSchema.safeParse({ kind: "broadcast", sdp: {} }).success).toBe(false);
  });
  it("accepts peer and upload metadata before a storage ID exists", () => {
    expect(attachmentRequestSchema.safeParse({ name: "notes.pdf", mimeType: "application/pdf", size: 100, conversationId: "c1" }).success).toBe(true);
  });
});
