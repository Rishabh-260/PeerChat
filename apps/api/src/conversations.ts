import { Router } from "express";
import { randomBytes } from "node:crypto";
import { groupSchema } from "@peerchat/contracts";
import { prisma, withMembers, withSender, asConversation, asMessage } from "./db.js";
import { ApiError, checkCapacity, normalizedDirectKey } from "./policy.js";
import { isDuplicate, route, realtime } from "./http.js";
import { revoke, userRoom } from "./socket.js";

export const conversations = Router();

async function ownedGroup(id: string, userId: string) {
  const room = await prisma.conversation.findFirst({
    where: { id, kind: "GROUP", archivedAt: null },
    include: { memberships: true }
  });
  if (!room) throw new ApiError(404, "Group not found.");
  if (!room.memberships.some((m) => m.userId === userId && m.role === "OWNER"))
    throw new ApiError(403, "Only the owner can manage this group.");
  return room.memberships.map((m) => m.userId);
}

conversations.get(
  "/conversations",
  route(async (req, res) => {
    const rows = await prisma.conversation.findMany({
      where: { archivedAt: null, memberships: { some: { userId: req.user!.id } } },
      include: { ...withMembers, messages: { orderBy: { createdAt: "desc" }, take: 1, include: withSender } },
      orderBy: { createdAt: "desc" }
    });
    res.json({
      conversations: rows.map((row) => ({
        ...asConversation(row),
        lastMessage: row.messages[0] ? asMessage(row.messages[0]) : null
      }))
    });
  })
);

conversations.get(
  "/conversations/:id",
  route(async (req, res) => {
    const room = await prisma.conversation.findFirst({
      where: { id: req.params.id!, archivedAt: null, memberships: { some: { userId: req.user!.id } } },
      include: withMembers
    });
    if (!room) throw new ApiError(404, "Conversation not found.");
    res.json({ conversation: asConversation(room) });
  })
);

conversations.post(
  "/conversations/group",
  route(async (req, res) => {
    const { name } = groupSchema.parse(req.body);
    const room = await prisma.conversation.create({
      data: { kind: "GROUP", name, memberships: { create: { userId: req.user!.id, role: "OWNER" } } },
      include: withMembers
    });
    res.status(201).json({ conversation: asConversation(room) });
  })
);

conversations.post(
  "/conversations/direct/:userId",
  route(async (req, res) => {
    const sender = req.user!.id;
    const other = req.params.userId!;
    if (sender === other) throw new ApiError(400, "Choose someone else to chat with.");
    const directKey = normalizedDirectKey(sender, other);
    const query = { where: { directKey }, include: withMembers };
    let room = await prisma.conversation.findUnique(query);
    if (!room) {
      if (!(await prisma.user.findUnique({ where: { id: other }, select: { id: true } })))
        throw new ApiError(404, "User not found.");
      room = await prisma.conversation
        .create({
          data: { kind: "DIRECT", directKey, memberships: { create: [{ userId: sender }, { userId: other }] } },
          include: withMembers
        })
        .catch((error) => {
          if (!isDuplicate(error)) throw error;
          return prisma.conversation.findUniqueOrThrow(query);
        });
      realtime(req).to(userRoom(other)).emit("conversation:updated");
    }
    res.json({ conversation: asConversation(room) });
  })
);

conversations.patch(
  "/conversations/:id",
  route(async (req, res) => {
    const id = req.params.id!;
    const members = await ownedGroup(id, req.user!.id);
    if (req.body?.archive === true) {
      await prisma.conversation.update({ where: { id }, data: { archivedAt: new Date() } });
      revoke(realtime(req), id, members, "archived");
      return res.json({ archived: true });
    }
    const { name } = groupSchema.parse(req.body);
    await prisma.conversation.update({ where: { id }, data: { name } });
    realtime(req).to(members.map(userRoom)).emit("conversation:updated");
    res.json({ conversation: { id, name } });
  })
);

conversations.post(
  "/conversations/:id/invites",
  route(async (req, res) => {
    const conversationId = req.params.id!;
    const createdById = req.user!.id;
    checkCapacity((await ownedGroup(conversationId, createdById)).length);
    const invite = await prisma.invite.create({
      data: {
        code: randomBytes(24).toString("base64url"),
        conversationId,
        createdById,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
      }
    });
    res.status(201).json({ code: invite.code, expiresAt: invite.expiresAt });
  })
);

conversations.post(
  "/invites/:code/join",
  route(async (req, res) => {
    const code = req.params.code!;
    const userId = req.user!.id;
    const { conversationId, members } = await prisma.$transaction(async (tx) => {
      // Serialize joins for the same group, including joins using different invites.
      await tx.$queryRaw`SELECT "id" FROM "Conversation"
      WHERE "id" = (SELECT "conversationId" FROM "Invite" WHERE "code" = ${code}) FOR UPDATE`;
      const invite = await tx.invite.findUnique({
        where: { code },
        include: { conversation: { include: { memberships: true } } }
      });
      if (!invite || invite.usedAt || invite.expiresAt <= new Date() || invite.conversation.archivedAt)
        throw new ApiError(410, "This invite is invalid or expired.");
      const members = invite.conversation.memberships.map((m) => m.userId);
      const conversationId = invite.conversationId;
      if (!members.includes(userId)) {
        checkCapacity(members.length);
        await tx.membership.create({ data: { conversationId, userId } });
        await tx.invite.update({ where: { code }, data: { usedAt: new Date() } });
      }
      return { conversationId, members };
    });
    realtime(req).to(members.map(userRoom)).emit("conversation:updated");
    res.json({ conversationId });
  })
);

conversations.delete(
  "/conversations/:id/members/:userId",
  route(async (req, res) => {
    const id = req.params.id!;
    const userId = req.params.userId!;
    const members = await ownedGroup(id, req.user!.id);
    if (userId === req.user!.id) throw new ApiError(400, "The owner cannot remove themselves.");
    const removed = await prisma.membership.deleteMany({ where: { conversationId: id, userId } });
    if (removed.count) {
      revoke(realtime(req), id, [userId], "removed");
      realtime(req)
        .to(members.filter((m) => m !== userId).map(userRoom))
        .emit("conversation:updated");
    }
    res.status(204).end();
  })
);
