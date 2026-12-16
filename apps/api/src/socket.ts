import type { DefaultEventsMap, Server, Socket } from "socket.io";
import { signalingSchema, type ClientToServerEvents, type ServerToClientEvents } from "@peerchat/contracts";
import type { AuthUser } from "./auth.js";
import { membersOf } from "./db.js";

type SocketData = { user: AuthUser; active?: string; requested?: string };
export type PeerChatServer = Server<ClientToServerEvents, ServerToClientEvents, DefaultEventsMap, SocketData>;
type PeerSocket = Socket<ClientToServerEvents, ServerToClientEvents, DefaultEventsMap, SocketData>;
export const userRoom = (id: string) => `user:${id}`;
const chatRoom = (id: string) => `chat:${id}`;

// Only browsers currently viewing this conversation negotiate channels.
function viewers(io: PeerChatServer, id: string) {
  const sockets = io.sockets.adapter.rooms.get(chatRoom(id)) ?? [];
  return Array.from(sockets, (key) => io.sockets.sockets.get(key)!).filter(Boolean);
}

function leave(socket: PeerSocket) {
  const { active, user } = socket.data;
  if (!active) return;
  socket.data.active = undefined;
  socket.to(chatRoom(active)).emit("peer:left", { conversationId: active, userId: user.id });
  void socket.leave(chatRoom(active));
}

export function revoke(io: PeerChatServer, conversationId: string, ids: string[], reason: "removed" | "archived") {
  for (const socket of viewers(io, conversationId)) {
    if (ids.includes(socket.data.user.id)) leave(socket);
  }
  io.to(ids.map(userRoom)).emit("conversation:revoked", { conversationId, reason });
}

export function attachSocketHandlers(io: PeerChatServer) {
  io.on("connection", (socket) => {
    const userId = socket.data.user.id;
    void socket.join(userRoom(userId));

    socket.on("conversation:join", async (payload, ack) => {
      const id = payload?.conversationId;
      if (typeof ack !== "function" || typeof id !== "string") return;
      const refused = { ok: false, peers: [] };
      socket.data.requested = id;
      try {
        await membersOf(id, userId);
        if (!socket.connected || socket.data.requested !== id) return ack(refused);
        leave(socket);
        const peers = viewers(io, id);
        // Limit each account to one browser in the mesh for this chat.
        if (peers.some((peer) => peer.data.user.id === userId)) return ack(refused);
        socket.data.active = id;
        void socket.join(chatRoom(id));
        ack({ ok: true, peers: peers.map((s) => s.data.user.id) });
      } catch {
        ack(refused);
      }
    });

    socket.on("conversation:leave", (payload) => {
      const id = payload?.conversationId;
      if (socket.data.requested === id) socket.data.requested = undefined;
      if (socket.data.active === id) leave(socket);
    });
    socket.on("disconnecting", () => leave(socket));

    socket.on("rtc:signal", (payload) => {
      if (!payload?.conversationId || payload.conversationId !== socket.data.active || payload.toUserId === userId)
        return;
      const signal = signalingSchema.safeParse(payload.signal);
      if (!signal.success) return;
      const peer = viewers(io, payload.conversationId).find((s) => s.data.user.id === payload.toUserId);
      peer?.emit("rtc:signal", { conversationId: payload.conversationId, fromUserId: userId, signal: signal.data });
    });
  });
}
