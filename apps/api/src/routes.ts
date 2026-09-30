import { Router } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { ZodError } from "zod";
import { attachmentRequestSchema, attachmentSchema, groupSchema, loginSchema, messageSchema, registerSchema } from "@peerchat/contracts";
import { prisma } from "./db.js";
import { requireAuth, setSession, type AuthUser } from "./auth.js";
import { cloudinary, cloudinaryReady } from "./cloudinary.js";
import { env } from "./env.js";
import { isAllowedUpload, MAX_FILE_BYTES, MAX_GROUP_MEMBERS, normalizedDirectKey } from "./policy.js";

export const apiRouter = Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });
const safeUser = (u: { id: string; email: string; displayName: string }) => ({ id: u.id, email: u.email, displayName: u.displayName });
const asConversation = (c: any) => ({ id: c.id, kind: c.kind, name: c.name, createdAt: c.createdAt.toISOString(), memberIds: c.memberships.map((m: any) => m.userId), members: c.memberships.map((m: any) => ({ ...safeUser(m.user), role: m.role })) });
const asMessage = (m: any) => ({ id: m.id, conversationId: m.conversationId, senderId: m.senderId, senderName: m.sender.displayName, text: m.text, createdAt: m.createdAt.toISOString() });
const asAttachment = (a: any) => ({ id: a.id, conversationId: a.conversationId, uploaderId: a.uploaderId, storage: a.storage, name: a.name, mimeType: a.mimeType, size: a.size, createdAt: a.createdAt.toISOString() });
const publishAttachment = (req: any, attachment: ReturnType<typeof asAttachment>) => req.app.get("io")?.to(`conversation:${attachment.conversationId}`).emit("attachment:new", attachment);
const badInput = (error: ZodError) => ({ error: "Check the submitted values.", details: error.flatten() });

async function isMember(conversationId: string, userId: string) {
  return Boolean(await prisma.conversation.findFirst({ where: { id: conversationId, archivedAt: null, memberships: { some: { userId } } }, select: { id: true } }));
}
async function getConversation(id: string) {
  return prisma.conversation.findUnique({ where: { id }, include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } } } });
}

apiRouter.post("/auth/register", authLimiter, async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  const email = parsed.data.email.toLowerCase();
  const exists = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (exists) return res.status(409).json({ error: "An account with this email already exists." });
  const user = await prisma.user.create({ data: { email, displayName: parsed.data.displayName, passwordHash: await bcrypt.hash(parsed.data.password, 12) } });
  const sessionUser = safeUser(user);
  setSession(res, sessionUser);
  return res.status(201).json({ user: sessionUser });
});

apiRouter.post("/auth/login", authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
  if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return res.status(401).json({ error: "Email or password is incorrect." });
  const sessionUser = safeUser(user);
  setSession(res, sessionUser);
  return res.json({ user: sessionUser });
});

apiRouter.post("/auth/logout", (_req, res) => {
  res.clearCookie("peerchat_session", { httpOnly: true, secure: env.nodeEnv === "production", sameSite: env.nodeEnv === "production" ? "none" : "lax", domain: env.cookieDomain, path: "/" });
  res.status(204).end();
});
apiRouter.get("/auth/me", requireAuth, (req, res) => res.json({ user: req.user }));
apiRouter.get("/users", requireAuth, async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 80);
  if (q.length < 2) return res.json({ users: [] });
  const users = await prisma.user.findMany({ where: { id: { not: req.user!.id }, OR: [{ email: { contains: q, mode: "insensitive" } }, { displayName: { contains: q, mode: "insensitive" } }] }, select: { id: true, email: true, displayName: true }, take: 10 });
  return res.json({ users });
});

apiRouter.get("/conversations", requireAuth, async (req, res) => {
  const rows = await prisma.conversation.findMany({ where: { archivedAt: null, memberships: { some: { userId: req.user!.id } } }, include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } }, messages: { orderBy: { createdAt: "desc" }, take: 1, include: { sender: { select: { displayName: true } } } } }, orderBy: { createdAt: "desc" } });
  return res.json({ conversations: rows.map((c) => ({ ...asConversation(c), lastMessage: c.messages[0] ? asMessage(c.messages[0]) : null })) });
});

apiRouter.post("/conversations/group", requireAuth, async (req, res) => {
  const parsed = groupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  const conversation = await prisma.conversation.create({ data: { kind: "GROUP", name: parsed.data.name, memberships: { create: { userId: req.user!.id, role: "OWNER" } } }, include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } } } });
  return res.status(201).json({ conversation: asConversation(conversation) });
});

apiRouter.post("/conversations/direct/:userId", requireAuth, async (req, res) => {
  const otherId = String(req.params.userId);
  if (otherId === req.user!.id) return res.status(400).json({ error: "You cannot start a direct conversation with yourself." });
  const other = await prisma.user.findUnique({ where: { id: otherId }, select: { id: true } });
  if (!other) return res.status(404).json({ error: "User not found." });
  const directKey = normalizedDirectKey(req.user!.id, other.id);
  let conversation = await prisma.conversation.findUnique({ where: { directKey }, include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } } } });
  if (!conversation) {
    try {
      conversation = await prisma.conversation.create({ data: { kind: "DIRECT", directKey, memberships: { create: [{ userId: req.user!.id }, { userId: other.id }] } }, include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } } } });
    } catch (err: any) {
      if (err?.code !== "P2002") throw err;
      conversation = await prisma.conversation.findUnique({
        where: { directKey },
        include: { memberships: { include: { user: { select: { id: true, email: true, displayName: true } } } } }
      });
    }
  }
  return res.status(200).json({ conversation: asConversation(conversation) });
});

apiRouter.get("/conversations/:id", requireAuth, async (req, res) => {
  const conversation = await getConversation(String(req.params.id));
  if (!conversation || !(await isMember(conversation.id, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  return res.json({ conversation: asConversation(conversation) });
});

apiRouter.patch("/conversations/:id", requireAuth, async (req, res) => {
  const c = await getConversation(String(req.params.id));
  if (!c || c.kind !== "GROUP" || c.archivedAt) return res.status(404).json({ error: "Group not found." });
  const membership = c.memberships.find((m) => m.userId === req.user!.id);
  if (!membership || membership.role !== "OWNER") return res.status(403).json({ error: "Only a group owner can update this group." });
  if (req.body.archive === true) {
    const updated = await prisma.conversation.update({ where: { id: c.id }, data: { archivedAt: new Date() } });
    const io = req.app.get("io");
    io?.to(`conversation:${c.id}`).emit("conversation:revoked", { conversationId: c.id, reason: "archived" });
    return res.json({ archived: Boolean(updated.archivedAt) });
  }
  const parsed = groupSchema.safeParse({ name: req.body.name });
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  const updated = await prisma.conversation.update({ where: { id: c.id }, data: { name: parsed.data.name } });
  return res.json({ conversation: { id: updated.id, name: updated.name } });
});

apiRouter.post("/conversations/:id/invites", requireAuth, async (req, res) => {
  const c = await getConversation(String(req.params.id));
  if (!c || c.kind !== "GROUP" || c.archivedAt) return res.status(404).json({ error: "Group not found." });
  const owner = c.memberships.find((m) => m.userId === req.user!.id && m.role === "OWNER");
  if (!owner) return res.status(403).json({ error: "Only a group owner can create an invite." });
  if (c.memberships.length >= MAX_GROUP_MEMBERS) return res.status(409).json({ error: `P2P groups support up to ${MAX_GROUP_MEMBERS} members.` });
  const code = randomBytes(24).toString("base64url");
  const invite = await prisma.invite.create({ data: { code, conversationId: c.id, createdById: req.user!.id, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) } });
  return res.status(201).json({ code: invite.code, expiresAt: invite.expiresAt.toISOString() });
});

apiRouter.post("/invites/:code/join", requireAuth, async (req, res) => {
  const invite = await prisma.invite.findUnique({ where: { code: String(req.params.code) }, include: { conversation: { include: { memberships: true } } } });
  if (!invite || invite.usedAt || invite.expiresAt < new Date() || invite.conversation.archivedAt) return res.status(410).json({ error: "This invite is invalid or expired." });
  const alreadyMember = invite.conversation.memberships.some((m) => m.userId === req.user!.id);
  if (!alreadyMember && invite.conversation.memberships.length >= MAX_GROUP_MEMBERS) return res.status(409).json({ error: `This group is full. P2P groups support up to ${MAX_GROUP_MEMBERS} members.` });
  await prisma.$transaction(async (tx) => {
    if (!alreadyMember) await tx.membership.create({ data: { conversationId: invite.conversationId, userId: req.user!.id, role: "MEMBER" } });
    await tx.invite.update({ where: { id: invite.id }, data: { usedAt: new Date() } });
  });
  return res.json({ conversationId: invite.conversationId });
});

apiRouter.delete("/conversations/:id/members/:userId", requireAuth, async (req, res) => {
  const c = await getConversation(String(req.params.id));
  if (!c || c.kind !== "GROUP" || c.archivedAt) return res.status(404).json({ error: "Group not found." });
  if (!c.memberships.some((m) => m.userId === req.user!.id && m.role === "OWNER")) return res.status(403).json({ error: "Only a group owner can remove members." });
  if (String(req.params.userId) === req.user!.id) return res.status(400).json({ error: "The owner cannot remove themselves." });
  const targetId = String(req.params.userId);
  const removed = await prisma.membership.deleteMany({ where: { conversationId: c.id, userId: targetId } });
  if (removed.count) {
    const remaining = await prisma.membership.findMany({ where: { conversationId: c.id }, select: { userId: true } });
    const io = req.app.get("io");
    io?.to(`user:${targetId}`).emit("conversation:revoked", { conversationId: c.id, reason: "removed" });
    io?.to(`conversation:${c.id}`).emit("conversation:members", { conversationId: c.id, memberIds: remaining.map((member) => member.userId) });
  }
  return res.status(204).end();
});

apiRouter.get("/conversations/:id/messages", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  if (!(await isMember(id, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  const take = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
  const rows = await prisma.message.findMany({ where: { conversationId: id }, include: { sender: { select: { displayName: true } } }, orderBy: { createdAt: "desc" }, take: take + 1, ...(typeof req.query.before === "string" ? { cursor: { id: req.query.before }, skip: 1 } : {}) });
  const hasMore = rows.length > take;
  const messages = rows.slice(0, take).reverse().map(asMessage);
  const attachments = await prisma.attachment.findMany({ where: { conversationId: id }, orderBy: { createdAt: "desc" }, take: 100 });
  return res.json({ messages, attachments: attachments.map(asAttachment), hasMore });
});

apiRouter.post("/conversations/:id/messages", requireAuth, async (req, res) => {
  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  const conversationId = String(req.params.id);
  if (!(await isMember(conversationId, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  const message = await prisma.message.create({ data: { ...(parsed.data.id ? { id: parsed.data.id } : {}), conversationId, senderId: req.user!.id, text: parsed.data.text }, include: { sender: { select: { displayName: true } } } });
  console.log(JSON.stringify({ level: "info", event: "message.persisted", conversationId, senderId: req.user!.id, messageId: message.id }));
  return res.status(201).json({ message: asMessage(message) });
});

apiRouter.post("/attachments/peer", requireAuth, async (req, res) => {
  const parsed = attachmentRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  if (!isAllowedUpload(parsed.data.mimeType, parsed.data.size)) return res.status(400).json({ error: `Files must be 25 MB or smaller and use an allowed type.` });
  if (!(await isMember(parsed.data.conversationId, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  const attachment = await prisma.attachment.create({ data: { conversationId: parsed.data.conversationId, uploaderId: req.user!.id, storage: "PEER", name: parsed.data.name, mimeType: parsed.data.mimeType || "application/octet-stream", size: parsed.data.size } });
  const dto = asAttachment(attachment); publishAttachment(req, dto);
  return res.status(201).json({ attachment: dto });
});

apiRouter.post("/attachments/sign-upload", requireAuth, async (req, res) => {
  if (!cloudinaryReady) return res.status(503).json({ error: "Cloudinary fallback storage is not configured." });
  if (!env.cloudUploadPreset) return res.status(503).json({ error: "A size-limited Cloudinary upload preset is not configured." });
  const parsed = attachmentRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  if (!isAllowedUpload(parsed.data.mimeType, parsed.data.size)) return res.status(400).json({ error: "The file is too large or its type is not allowed." });
  if (!(await isMember(parsed.data.conversationId, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `${env.cloudFolder}/${parsed.data.conversationId}/${randomUUID()}`;
  const params = { timestamp, public_id: publicId, type: "authenticated", overwrite: false, upload_preset: env.cloudUploadPreset };
  const signature = cloudinary.utils.api_sign_request(params, env.cloudSecret);
  return res.json({ cloudName: env.cloudName, apiKey: env.cloudKey, timestamp, publicId, signature, type: "authenticated", uploadPreset: env.cloudUploadPreset, resourceType: "raw", maxBytes: MAX_FILE_BYTES, url: `https://api.cloudinary.com/v1_1/${env.cloudName}/raw/upload` });
});

apiRouter.post("/attachments/complete-upload", requireAuth, async (req, res) => {
  if (!cloudinaryReady) return res.status(503).json({ error: "Cloudinary storage is not configured." });
  const parsed = attachmentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(badInput(parsed.error));
  if (!isAllowedUpload(parsed.data.mimeType, parsed.data.size)) return res.status(400).json({ error: "The file is too large or its type is not allowed." });
  if (!(await isMember(parsed.data.conversationId, req.user!.id))) return res.status(404).json({ error: "Conversation not found." });
  const prefix = `${env.cloudFolder}/${parsed.data.conversationId}/`;
  if (!parsed.data.publicId.startsWith(prefix)) return res.status(400).json({ error: "The uploaded asset does not belong to this conversation." });
  const asset = await cloudinary.api.resource(parsed.data.publicId, { resource_type: "raw", type: "authenticated" });
  if (asset.type !== "authenticated" || asset.bytes !== parsed.data.size || asset.bytes > MAX_FILE_BYTES) return res.status(400).json({ error: "Uploaded asset metadata did not match." });
  const attachment = await prisma.attachment.create({ data: { conversationId: parsed.data.conversationId, uploaderId: req.user!.id, storage: "CLOUDINARY", publicId: parsed.data.publicId, name: parsed.data.name, mimeType: parsed.data.mimeType || "application/octet-stream", size: parsed.data.size } });
  const dto = asAttachment(attachment); publishAttachment(req, dto);
  return res.status(201).json({ attachment: dto });
});

apiRouter.get("/attachments/:id/download", requireAuth, async (req, res) => {
  const attachment = await prisma.attachment.findUnique({ where: { id: String(req.params.id) } });
  if (!attachment || !(await isMember(attachment.conversationId, req.user!.id))) return res.status(404).json({ error: "Attachment not found." });
  if (attachment.storage === "PEER" || !attachment.publicId) return res.status(410).json({ error: "This peer-to-peer attachment was not retained. Ask the sender to share it again." });
  if (!cloudinaryReady) return res.status(503).json({ error: "File storage is unavailable." });
  const format = path.extname(attachment.name).slice(1) || "bin";
  const url = cloudinary.utils.private_download_url(attachment.publicId, format, { resource_type: "raw", type: "authenticated", expires_at: Math.floor(Date.now() / 1000) + 5 * 60 });
  return res.json({ url, expiresInSeconds: 300 });
});
