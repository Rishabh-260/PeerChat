import { z } from "zod";

export const userSchema = z.object({ id: z.string(), email: z.string().email(), displayName: z.string() });
export type PublicUser = z.infer<typeof userSchema>;

export const conversationSchema = z.object({
  id: z.string(),
  kind: z.enum(["DIRECT", "GROUP"]),
  name: z.string().nullable(),
  memberIds: z.array(z.string()),
  createdAt: z.string()
});
export type Conversation = z.infer<typeof conversationSchema>;

export const chatMessageSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string(),
  senderId: z.string(),
  senderName: z.string(),
  text: z.string().max(4000),
  createdAt: z.string(),
  delivery: z.enum(["PENDING", "P2P", "SOCKET", "HISTORY"]).optional()
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const rtcEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat"), message: chatMessageSchema }),
  z.object({ type: z.literal("file-start"), transferId: z.string(), name: z.string().max(255), mimeType: z.string().max(150), size: z.number().int().positive().max(25 * 1024 * 1024), chunks: z.number().int().positive() }),
  z.object({ type: z.literal("file-chunk"), transferId: z.string(), index: z.number().int().nonnegative(), data: z.string().max(48_000) }),
  z.object({ type: z.literal("file-complete"), transferId: z.string() }),
  z.object({ type: z.literal("file-error"), transferId: z.string(), reason: z.string().max(300) })
]);
export type RtcEnvelope = z.infer<typeof rtcEnvelopeSchema>;

export const signalingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offer"), sdp: z.unknown() }),
  z.object({ kind: z.literal("answer"), sdp: z.unknown() }),
  z.object({ kind: z.literal("candidate"), candidate: z.unknown() })
]);
export type SignalingPayload = z.infer<typeof signalingSchema>;

export interface ServerToClientEvents {
  "rtc:signal": (payload: { conversationId: string; fromUserId: string; signal: SignalingPayload }) => void;
  "message:fallback": (message: ChatMessage) => void;
  "presence:update": (payload: { userId: string; online: boolean }) => void;
  "attachment:new": (attachment: { id: string; conversationId: string; uploaderId: string; storage: "PEER" | "CLOUDINARY"; name: string; mimeType: string; size: number; createdAt: string }) => void;
  "conversation:members": (payload: { conversationId: string; memberIds: string[] }) => void;
  "conversation:revoked": (payload: { conversationId: string; reason: "removed" | "archived" }) => void;
}
export interface ClientToServerEvents {
  "conversation:join": (payload: { conversationId: string }, ack: (result: { ok: boolean; error?: string }) => void) => void;
  "conversation:leave": (payload: { conversationId: string }) => void;
  "rtc:signal": (payload: { conversationId: string; toUserId: string; signal: SignalingPayload }) => void;
  "message:fallback": (payload: { conversationId: string; messageId: string; toUserIds: string[] }) => void;
  "attachment:refresh": (payload: { conversationId: string; attachmentId: string }) => void;
}

export const registerSchema = z.object({ email: z.string().email().max(254), password: z.string().min(10).max(128), displayName: z.string().trim().min(2).max(40) });
export const loginSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) });
export const groupSchema = z.object({ name: z.string().trim().min(2).max(60) });
export const messageSchema = z.object({ id: z.string().uuid().optional(), text: z.string().trim().min(1).max(4000) });
export const attachmentRequestSchema = z.object({ name: z.string().min(1).max(255), mimeType: z.string().max(150), size: z.number().int().positive().max(25 * 1024 * 1024), conversationId: z.string().min(1) });
export const attachmentSchema = attachmentRequestSchema.extend({ publicId: z.string().min(1) });
export const allowedUploadMimeTypes = [
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif",
  "application/pdf", "text/plain", "text/csv", "application/json",
  "application/zip", "application/x-zip-compressed",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
  "audio/mpeg", "audio/wav", "audio/ogg", "video/mp4", "video/webm"
] as const;
