import http from "node:http";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createHmac } from "node:crypto";
import { Server } from "socket.io";
import { env } from "./env.js";
import { prisma } from "./db.js";
import { requireAuth, tokenFromHeader } from "./auth.js";
import { apiRouter } from "./routes.js";
import { attachSocketHandlers, type PeerChatServer } from "./socket.js";

export const app = express();
export const httpServer = http.createServer(app);
export const io = new Server(httpServer, { cors: { origin: env.clientOrigin, credentials: true }, pingInterval: 25000, pingTimeout: 20000 }) as PeerChatServer;

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: env.clientOrigin, credentials: true }));
app.use("/api", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.headers.origin && req.headers.origin !== env.clientOrigin) return res.status(403).json({ error: "Request origin is not allowed." });
  next();
});
app.use(express.json({ limit: "1mb" }));
app.get("/health", (_req, res) => res.json({ ok: true, service: "peerchat-api", timestamp: new Date().toISOString() }));
app.get("/api/ice-config", requireAuth, (req, res) => {
  const iceServers: RTCIceServer[] = env.stunUrls.map((urls) => ({ urls }));
  if (env.turnUrls.length && env.turnSharedSecret) {
    const expires = Math.floor(Date.now() / 1000) + 60 * 60;
    const username = `${expires}:${req.user!.id}`;
    const credential = createHmac("sha1", env.turnSharedSecret).update(username).digest("base64");
    iceServers.push({ urls: env.turnUrls, username, credential });
  }
  return res.json({ iceServers });
});
app.use("/api", apiRouter);
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(JSON.stringify({ level: "error", message: err instanceof Error ? err.message : "Unknown error" }));
  res.status(500).json({ error: "Unexpected server error." });
});

io.use((socket, next) => {
  const user = tokenFromHeader(socket.handshake.headers.cookie, socket.handshake.auth?.token);
  if (!user) return next(new Error("Unauthorized"));
  socket.data.user = user;
  next();
});
attachSocketHandlers(io, prisma);
app.set("io", io);

export async function start() {
  await prisma.$connect();
  httpServer.listen(env.port, "0.0.0.0", () => console.log(JSON.stringify({ level: "info", event: "server.started", port: env.port })));
}
