import { describe, it, expect } from "vitest";
import { mergeEntries, type Message } from "./useChat";
import type { Attachment } from "@peerchat/contracts";

const message: Message = {
  id: crypto.randomUUID(),
  conversationId: "chat",
  senderId: "alice",
  senderName: "Alice",
  text: "Can we meet on Friday?",
  createdAt: "2026-10-05T18:00:00.000Z"
};

describe("chat history", () => {
  it("does not duplicate a direct message when the receipt is lost", () => {
    const first = { ...message, status: "P2P" } as const;
    const fallback = { ...message, status: "SOCKET" } as const;
    expect(mergeEntries([first], [fallback])).toEqual([first]);
    expect(mergeEntries([fallback], [first])).toEqual([first]);
  });
  it("uses the same ID for a retry after an interrupted save", () => {
    const saved = { ...message, status: "SAVED" } as const;
    const old: Message = { ...message, id: crypto.randomUUID(), createdAt: "2026-10-05T17:59:00.000Z" };
    const afterRetry = mergeEntries([{ ...message, status: "FAILED" }], [saved]);
    expect(mergeEntries([old, message], afterRetry)).toEqual([old, saved]);
  });
  it("distinguishes two transfers of the same file while merging storage updates", () => {
    const file: Attachment = {
      id: crypto.randomUUID(),
      conversationId: "chat",
      uploaderId: "alice",
      name: "trip.pdf",
      createdAt: message.createdAt,
      size: 123,
      mimeType: "application/pdf",
      storage: "PEER"
    };
    const other = { ...file, id: crypto.randomUUID() };
    const saved = { ...file, storage: "CLOUDINARY" } as const;
    expect(mergeEntries([file, other], [saved])).toEqual([saved, other]);
  });
});
