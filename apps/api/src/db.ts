import "dotenv/config";
import { neonConfig } from "@neondatabase/serverless";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient, type Prisma, type Attachment, type Message } from "@prisma/client";
import WebSocket from "ws";
import { ApiError } from "./policy.js";

function createClient() {
  if (process.env.NEON_WEBSOCKETS !== "true") return new PrismaClient();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for Neon.");
  neonConfig.webSocketConstructor = WebSocket;
  return new PrismaClient({
    adapter: new PrismaNeon({ connectionString, connectionTimeoutMillis: 15000 })
  });
}

export const prisma = createClient();
export const publicFields = { id: true, email: true, displayName: true } as const;
export const withMembers = { memberships: { include: { user: { select: publicFields } } } } as const;
export const withSender = { sender: { select: { displayName: true } } } as const;

type Room = Prisma.ConversationGetPayload<{ include: typeof withMembers }>;

export function asConversation(room: Room) {
  return {
    id: room.id,
    name: room.name,
    kind: room.kind,
    createdAt: room.createdAt.toISOString(),
    memberIds: room.memberships.map((m) => m.userId),
    members: room.memberships.map((m) => ({ ...m.user, role: m.role }))
  };
}

export function asMessage({ sender, createdAt, ...message }: Message & { sender: { displayName: string } }) {
  return { ...message, senderName: sender.displayName, createdAt: createdAt.toISOString() };
}

export function asAttachment({ publicId, createdAt, ...attachment }: Attachment) {
  return { ...attachment, createdAt: createdAt.toISOString() };
}

export async function membersOf(id: string, userId: string) {
  const room = await prisma.conversation.findFirst({
    where: { id, archivedAt: null, memberships: { some: { userId } } },
    select: { memberships: { select: { userId: true } } }
  });
  if (!room) throw new ApiError(404, "Conversation not found.");
  return room.memberships.map((m) => m.userId);
}
