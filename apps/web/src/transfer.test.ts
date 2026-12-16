import { describe, expect, it, vi } from "vitest";
import { CHUNK_BYTES, MAX_FILE_BYTES } from "@peerchat/contracts";
import { BUFFER_LIMIT, IncomingFile, streamFile } from "./transfer";

const start = {
  type: "file-start",
  transferId: crypto.randomUUID(),
  name: "notes.txt",
  mimeType: "text/plain",
  size: CHUNK_BYTES + 1
} as const;
describe("ordered binary file transfer", () => {
  it("streams the full 25 MB to three peers in 12 KB frames and a final remainder", async () => {
    const bytes = new Uint8Array(MAX_FILE_BYTES);
    bytes.set([0, 1, 127, 128, 255]);
    bytes[bytes.length - 1] = 42;
    const incoming = new IncomingFile({ ...start, size: bytes.length });
    const send = vi.fn((frame: ArrayBuffer) => incoming.append(frame));
    const others = [vi.fn(), vi.fn()];
    const channels = [send, ...others].map((fn) => ({ send: fn, bufferedAmount: 0 }) as unknown as RTCDataChannel);
    const progress = vi.fn();
    await streamFile(new Blob([bytes]), channels, progress);
    expect(CHUNK_BYTES).toBe(12288);
    for (const fn of [send, ...others]) expect(fn).toHaveBeenCalledTimes(Math.ceil(bytes.length / CHUNK_BYTES));
    expect(progress).toHaveBeenLastCalledWith(bytes.length);
    const file = incoming.finish(start.transferId)!;
    expect(file.size).toBe(bytes.length);
    expect(new Uint8Array(await file.slice(0, 5).arrayBuffer())).toEqual(bytes.slice(0, 5));
    expect(new Uint8Array(await file.slice(-1).arrayBuffer())[0]).toBe(42);
  });
  it("pauses for the slowest peer and aborts if its channel closes", async () => {
    const channel = Object.assign(new EventTarget(), {
      send: vi.fn(),
      readyState: "open",
      bufferedAmount: BUFFER_LIMIT + 1
    });
    const channels = [channel as unknown as RTCDataChannel];
    const upload = streamFile(new Blob(["first"]), channels, vi.fn());
    await vi.waitFor(() => expect(channel).toHaveProperty("bufferedAmountLowThreshold", BUFFER_LIMIT / 2));
    expect(channel.send).not.toHaveBeenCalled();
    channel.bufferedAmount = 0;
    channel.dispatchEvent(new Event("bufferedamountlow"));
    await upload;
    expect(channel.send).toHaveBeenCalledOnce();

    channel.bufferedAmount = BUFFER_LIMIT + 1;
    const listen = vi.spyOn(channel, "addEventListener");
    const interrupted = streamFile(new Blob(["second"]), channels, vi.fn());
    await vi.waitFor(() => expect(listen).toHaveBeenCalled());
    channel.readyState = "closed";
    channel.dispatchEvent(new Event("close"));
    await expect(interrupted).rejects.toThrow(/interrupted/);
    expect(channel.send).toHaveBeenCalledOnce();
  });
  it("rejects short, oversized, excess and incomplete data", () => {
    const file = new IncomingFile(start);
    expect(file.append(new ArrayBuffer(2))).toBe(false);
    expect(file.append(new ArrayBuffer(CHUNK_BYTES + 1))).toBe(false);
    expect(file.append(new ArrayBuffer(CHUNK_BYTES))).toBe(true);
    expect(file.finish(start.transferId)).toBeNull();
    expect(file.append(new ArrayBuffer(1))).toBe(true);
    expect(file.append(new ArrayBuffer(1))).toBe(false);
    expect(file.finish("other")).toBeNull();
    expect(file.finish(start.transferId)?.size).toBe(start.size);
  });
});
