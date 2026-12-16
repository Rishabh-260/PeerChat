import { CHUNK_BYTES, type RtcEnvelope } from "@peerchat/contracts";

type Start = Extract<RtcEnvelope, { type: "file-start" }>;

// An ordered, reliable RTCDataChannel preserves each send() as one frame.
// A start and end marker let us use all 12 KiB of each frame for file data.
export class IncomingFile {
  private parts: ArrayBuffer[] = [];
  private received = 0;
  constructor(readonly meta: Start) {}

  append(bytes: ArrayBuffer) {
    const expected = Math.min(CHUNK_BYTES, this.meta.size - this.received);
    if (!expected || bytes.byteLength !== expected) return false;
    this.parts.push(bytes);
    this.received += expected;
    return true;
  }

  finish(id: string) {
    if (id !== this.meta.transferId || this.received !== this.meta.size) return null;
    return new Blob(this.parts, { type: this.meta.mimeType });
  }
}

export const BUFFER_LIMIT = 512 * 1024;
function waitForBuffer(channel: RTCDataChannel) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      channel.removeEventListener("bufferedamountlow", finish);
      channel.removeEventListener("close", finish);
      if (channel.readyState !== "open" || channel.bufferedAmount > BUFFER_LIMIT)
        reject(new Error("The peer transfer was interrupted."));
      else resolve();
    };
    const timer = setTimeout(finish, 15000);
    channel.bufferedAmountLowThreshold = BUFFER_LIMIT / 2;
    channel.addEventListener("bufferedamountlow", finish);
    channel.addEventListener("close", finish);
    if (channel.readyState !== "open" || channel.bufferedAmount <= channel.bufferedAmountLowThreshold) finish();
  });
}

export async function streamFile(file: Blob, channels: RTCDataChannel[], progress: (bytes: number) => void) {
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    const bytes = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
    for (const channel of channels) {
      if (channel.bufferedAmount > BUFFER_LIMIT) await waitForBuffer(channel);
      channel.send(bytes);
    }
    progress(offset + bytes.byteLength);
  }
}
