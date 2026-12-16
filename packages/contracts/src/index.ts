import { z } from "zod";

export const MAX_GROUP_MEMBERS = 4;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const CHUNK_BYTES = 12 * 1024;
export const allowedUploadMimeTypes = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/json",
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "video/mp4",
  "video/webm"
] as const;

const email = z.string().trim().email().max(254).toLowerCase();
export const registerSchema = z.object({
  email,
  password: z.string().min(10).max(128),
  displayName: z.string().trim().min(2).max(40)
});
export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const userSchema = z.object({ id: z.string(), email, displayName: z.string() });
export type PublicUser = z.infer<typeof userSchema>;

export const groupSchema = z.object({ name: z.string().trim().min(2).max(60) });
export const messageSchema = z.object({
  id: z.string().uuid().optional(),
  text: z.string().trim().min(1).max(4000),
  receivedBy: z
    .array(z.string())
    .max(MAX_GROUP_MEMBERS - 1)
    .default([])
});
export const chatMessageSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string(),
  senderId: z.string(),
  senderName: z.string().max(40),
  text: messageSchema.shape.text,
  createdAt: z.string().datetime()
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export const conversationSchema = z.object({
  id: z.string(),
  kind: z.enum(["DIRECT", "GROUP"]),
  name: z.string().nullable(),
  memberIds: z.array(z.string()),
  createdAt: z.string(),
  members: z.array(userSchema.extend({ role: z.enum(["OWNER", "MEMBER"]) })),
  lastMessage: chatMessageSchema.nullish()
});
export type Conversation = z.infer<typeof conversationSchema>;

export const fileSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.enum(allowedUploadMimeTypes),
  size: z.number().int().positive().max(MAX_FILE_BYTES)
});
export const attachmentRequestSchema = fileSchema.extend({ conversationId: z.string().min(1) });
export const peerAttachmentSchema = attachmentRequestSchema.extend({ id: z.string().uuid() });
export const attachmentSchema = attachmentRequestSchema.extend({
  id: z.string().uuid().optional(),
  publicId: z.string().min(1)
});
export interface Attachment {
  id: string;
  conversationId: string;
  uploaderId: string;
  storage: "PEER" | "CLOUDINARY";
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
}

// Only control messages are JSON. Each ordered channel carries one binary stream per direction.
const transferId = z.string().uuid();
export const rtcEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat"), message: chatMessageSchema }),
  z.object({ type: z.literal("received"), id: z.string().uuid() }),
  fileSchema.extend({ type: z.literal("file-start"), transferId }),
  z.object({ type: z.literal("file-complete"), transferId })
]);
export type RtcEnvelope = z.infer<typeof rtcEnvelopeSchema>;

export const signalingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offer"), sdp: z.string().min(1) }),
  z.object({ kind: z.literal("answer"), sdp: z.string().min(1) }),
  z.object({
    kind: z.literal("candidate"),
    candidate: z.object({
      candidate: z.string(),
      sdpMid: z.string().nullish(),
      sdpMLineIndex: z.number().int().nullish(),
      usernameFragment: z.string().nullish()
    })
  })
]);
export type SignalingPayload = z.infer<typeof signalingSchema>;
export type Signal = { conversationId: string; fromUserId: string; signal: SignalingPayload };
export interface ServerToClientEvents {
  "rtc:signal": (payload: Signal) => void;
  "message:fallback": (message: ChatMessage) => void;
  "peer:left": (payload: { conversationId: string; userId: string }) => void;
  "attachment:new": (attachment: Attachment) => void;
  "conversation:updated": () => void;
  "conversation:revoked": (payload: { conversationId: string; reason: "removed" | "archived" }) => void;
}
export interface ClientToServerEvents {
  "conversation:join": (
    payload: { conversationId: string },
    ack: (result: { ok: boolean; peers: string[] }) => void
  ) => void;
  "conversation:leave": (payload: { conversationId: string }) => void;
  "rtc:signal": (payload: { conversationId: string; toUserId: string; signal: SignalingPayload }) => void;
}
