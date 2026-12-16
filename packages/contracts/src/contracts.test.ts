import { describe, expect, it } from "vitest";
import {
  attachmentRequestSchema,
  rtcEnvelopeSchema,
  signalingSchema,
  messageSchema,
  MAX_FILE_BYTES
} from "./index.js";

describe("shared realtime contracts", () => {
  const start = {
    type: "file-start",
    transferId: crypto.randomUUID(),
    name: "doc.pdf",
    mimeType: "application/pdf",
    size: MAX_FILE_BYTES
  };
  it("applies the upload limits before accepting a peer stream", () => {
    expect(rtcEnvelopeSchema.safeParse(start).success).toBe(true);
    expect(rtcEnvelopeSchema.safeParse({ ...start, size: MAX_FILE_BYTES + 1 }).success).toBe(false);
    expect(rtcEnvelopeSchema.safeParse({ ...start, mimeType: "application/octet-stream" }).success).toBe(false);
  });
  it("rejects signaling messages outside the declared event kinds", () => {
    expect(signalingSchema.safeParse({ kind: "broadcast", sdp: {} }).success).toBe(false);
  });
  it("accepts metadata before a storage ID exists", () => {
    expect(attachmentRequestSchema.safeParse({ ...start, conversationId: "c1" }).success).toBe(true);
  });
  it("defaults to fallback for everyone and bounds acknowledgements", () => {
    expect(messageSchema.parse({ text: "Hello" }).receivedBy).toEqual([]);
    expect(messageSchema.safeParse({ text: "Hello", receivedBy: ["1", "2", "3", "4"] }).success).toBe(false);
  });
});
