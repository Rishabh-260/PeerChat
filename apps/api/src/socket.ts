import type { PrismaClient } from "@prisma/client";
import type { DefaultEventsMap, Server, Socket } from "socket.io";
import { chatMessageSchema, signalingSchema, type ClientToServerEvents, type ServerToClientEvents } from "@peerchat/contracts";
import type { AuthUser } from "./auth.js";

type SocketData = { user: AuthUser };
type InterServerEvents = DefaultEventsMap;
export type PeerChatServer = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
const roomForConversation = (id: string) => `conversation:${id}`;
const roomForUser = (id: string) => `user:${id}`;
const activeMemberWhere = (conversationId: string, userId: string) => ({ id: conversationId, archivedAt: null, memberships: { some: { userId } } });

export function attachSocketHandlers(io: PeerChatServer, prisma: PrismaClient) {
  io.on("connection", (socket) => {
    const s = socket as TypedSocket;
    const user = s.data.user;
    void s.join(roomForUser(user.id));
    void prisma.membership.findMany({ where: { userId: user.id }, select: { conversationId: true } }).then((memberships) => {
      memberships.forEach(({ conversationId }) => io.to(roomForConversation(conversationId)).emit("presence:update", { userId: user.id, online: true }));
    }).catch((error) => console.error("presence lookup failed", error));

    s.on("conversation:join", async ({ conversationId }, ack) => {
      try {
        const membership = await prisma.conversation.findFirst({ where: activeMemberWhere(conversationId, user.id), select: { id: true } });
        if (!membership) return ack({ ok: false, error: "You are not a member of this conversation." });
        await s.join(roomForConversation(conversationId));
        const members = await prisma.membership.findMany({ where: { conversationId }, select: { userId: true } });
        await Promise.all(members.filter((member) => member.userId !== user.id).map(async ({ userId }) => {
          const sockets = await io.in(roomForUser(userId)).fetchSockets();
          if (sockets.length) {
            s.emit("presence:update", { userId, online: true });
            s.to(roomForConversation(conversationId)).emit("presence:update", { userId: user.id, online: true });
          }
        }));
        ack({ ok: true });
      } catch { ack({ ok: false, error: "Could not join this conversation." }); }
    });

    s.on("conversation:leave", ({ conversationId }) => {
      if (typeof conversationId === "string") void s.leave(roomForConversation(conversationId));
    });

    s.on("rtc:signal", async (payload) => {
      try {
        if (!payload || typeof payload.conversationId !== "string" || typeof payload.toUserId !== "string") return;
        const signal = signalingSchema.safeParse(payload.signal);
        if (!signal.success) return;
        const sender = await prisma.conversation.findFirst({ where: activeMemberWhere(payload.conversationId, user.id), select: { id: true } });
        const recipient = await prisma.conversation.findFirst({ where: activeMemberWhere(payload.conversationId, payload.toUserId), select: { id: true } });
        if (!sender || !recipient || !s.rooms.has(roomForConversation(payload.conversationId))) return;
        io.to(roomForUser(payload.toUserId)).emit("rtc:signal", { conversationId: payload.conversationId, fromUserId: user.id, signal: signal.data });
      } catch (error) { console.error("signaling relay failed", error); }
    });

    s.on("message:fallback", async (payload) => {
      try {
        if (!payload || !Array.isArray(payload.toUserIds) || payload.toUserIds.length > 4) return;
        const membership = await prisma.conversation.findFirst({ where: activeMemberWhere(payload.conversationId, user.id), select: { id: true } });
        const message = await prisma.message.findUnique({ where: { id: payload.messageId }, include: { sender: { select: { displayName: true } } } });
        if (!membership || !message || message.senderId !== user.id || message.conversationId !== payload.conversationId) return;
        const recipients = [...new Set(payload.toUserIds)].filter((id: string) => id !== user.id);
        const valid = await prisma.membership.findMany({ where: { conversationId: payload.conversationId, conversation: { is: { archivedAt: null } }, userId: { in: recipients } }, select: { userId: true } });
        const allowed = new Set(valid.map((entry) => entry.userId));
        const envelope = chatMessageSchema.parse({ id: message.id, conversationId: message.conversationId, senderId: user.id, senderName: message.sender.displayName, text: message.text, createdAt: message.createdAt.toISOString(), delivery: "SOCKET" });
        const deliveredTo = recipients.filter((id) => allowed.has(id));
        deliveredTo.forEach((id) => io.to(roomForUser(id)).emit("message:fallback", envelope));
        console.log(JSON.stringify({ level: "info", event: "message.socket_fallback", conversationId: payload.conversationId, recipientCount: deliveredTo.length }));
      } catch (error) { console.error("message fallback failed", error); }
    });

    s.on("attachment:refresh", async ({ conversationId, attachmentId }) => {
      try {
        const attachment = await prisma.attachment.findUnique({ where: { id: attachmentId } });
        const member = await prisma.conversation.findFirst({ where: activeMemberWhere(conversationId, user.id), select: { id: true } });
        if (!member || !attachment || attachment.conversationId !== conversationId || attachment.uploaderId !== user.id) return;
        io.to(roomForConversation(conversationId)).emit("attachment:new", { id: attachment.id, conversationId, uploaderId: attachment.uploaderId, storage: attachment.storage, name: attachment.name, mimeType: attachment.mimeType, size: attachment.size, createdAt: attachment.createdAt.toISOString() });
      } catch (error) { console.error("attachment notification failed", error); }
    });

    s.on("disconnect", async () => {
      try {
        const sockets = await io.in(roomForUser(user.id)).fetchSockets();
        if (sockets.length) return;
        const memberships = await prisma.membership.findMany({ where: { userId: user.id }, select: { conversationId: true } });
        memberships.forEach(({ conversationId }) => io.to(roomForConversation(conversationId)).emit("presence:update", { userId: user.id, online: false }));
      } catch (error) { console.error("presence disconnect failed", error); }
    });
  });
}
