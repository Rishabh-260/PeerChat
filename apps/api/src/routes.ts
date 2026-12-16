import { Router } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { loginSchema, registerSchema, messageSchema, userSchema } from "@peerchat/contracts";
import { prisma, publicFields, membersOf, withSender, asMessage, asAttachment } from "./db.js";
import { createSessionToken, requireAuth } from "./auth.js";
import { ApiError, fallbackRecipients } from "./policy.js";
import { isDuplicate, realtime, route } from "./http.js";
import { userRoom } from "./socket.js";
import { conversations } from "./conversations.js";
import { attachments } from "./attachments.js";

export const apiRouter = Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

apiRouter.post(
  "/auth/register",
  authLimiter,
  route(async (req, res) => {
    const { email, password, displayName } = registerSchema.parse(req.body);
    try {
      const user = await prisma.user.create({
        data: { email, displayName, passwordHash: await bcrypt.hash(password, 12) },
        select: publicFields
      });
      res.status(201).json({ user, token: createSessionToken(user) });
    } catch (error) {
      if (isDuplicate(error)) throw new ApiError(409, "An account with this email already exists.");
      throw error;
    }
  })
);

apiRouter.post(
  "/auth/login",
  authLimiter,
  route(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const row = await prisma.user.findUnique({ where: { email } });
    if (!row || !(await bcrypt.compare(password, row.passwordHash)))
      throw new ApiError(401, "Email or password is incorrect.");
    const user = userSchema.parse(row);
    res.json({ user, token: createSessionToken(user) });
  })
);

apiRouter.post("/auth/logout", (_req, res) => res.status(204).end());
apiRouter.use(requireAuth);
apiRouter.get("/auth/me", (req, res) => res.json({ user: userSchema.parse(req.user) }));
apiRouter.get(
  "/users",
  route(async (req, res) => {
    const q = String(req.query.q ?? "")
      .trim()
      .slice(0, 80);
    if (q.length < 2) return res.json({ users: [] });
    const match = { contains: q, mode: "insensitive" } as const;
    const users = await prisma.user.findMany({
      where: { id: { not: req.user!.id }, OR: [{ email: match }, { displayName: match }] },
      select: publicFields,
      take: 10
    });
    res.json({ users });
  })
);

apiRouter.use(conversations);
apiRouter.use("/attachments", attachments);

apiRouter.get(
  "/conversations/:id/messages",
  route(async (req, res) => {
    const conversationId = req.params.id!;
    await membersOf(conversationId, req.user!.id);
    const take = Math.max(1, Math.min(100, Math.trunc(Number(req.query.limit)) || 50));
    const before = typeof req.query.before === "string" ? req.query.before : undefined;
    const [rows, files] = await Promise.all([
      prisma.message.findMany({
        where: { conversationId },
        include: withSender,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: take + 1,
        ...(before ? { cursor: { id: before }, skip: 1 } : {})
      }),
      before
        ? []
        : prisma.attachment.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 100 })
    ]);
    res.json({
      messages: rows.slice(0, take).reverse().map(asMessage),
      attachments: files.map(asAttachment),
      hasMore: rows.length > take
    });
  })
);

apiRouter.post(
  "/conversations/:id/messages",
  route(async (req, res) => {
    const { id, text, receivedBy } = messageSchema.parse(req.body);
    const conversationId = req.params.id!;
    const senderId = req.user!.id;
    const members = await membersOf(conversationId, senderId);
    const row = await prisma.message
      .create({ data: { id, conversationId, senderId, text }, include: withSender })
      .catch(async (error) => {
        // A lost HTTP response can lead to a retry of an already committed message.
        if (!id || !isDuplicate(error)) throw error;
        const previous = await prisma.message.findUnique({ where: { id }, include: withSender });
        if (
          !previous ||
          previous.conversationId !== conversationId ||
          previous.senderId !== senderId ||
          previous.text !== text
        )
          throw new ApiError(409, "This message ID is already in use.");
        return previous;
      });
    const message = asMessage(row);
    const io = realtime(req);
    // A peer receipt only covers one tab. Other open sessions still need the update.
    const confirmed = receivedBy.filter((id) => io.sockets.adapter.rooms.get(userRoom(id))?.size === 1);
    const targets = fallbackRecipients(members, senderId, confirmed);
    if (targets.length) io.to(targets.map(userRoom)).emit("message:fallback", message);
    res.status(201).json({ message });
  })
);
