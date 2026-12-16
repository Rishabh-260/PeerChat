import type { Request, Response, RequestHandler, ErrorRequestHandler } from "express";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { ApiError } from "./policy.js";
import type { PeerChatServer } from "./socket.js";

// Express 4 needs rejected promises forwarded to its error middleware.
export function route(handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}
export function realtime(req: Request): PeerChatServer {
  return req.app.get("io");
}

export function isDuplicate(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
  if (err instanceof ZodError)
    return res.status(400).json({ error: "Check the submitted values.", details: err.flatten() });
  if (isDuplicate(err)) return res.status(409).json({ error: "That record already exists." });
  if (err.type === "entity.parse.failed" || err.type === "entity.too.large")
    return res.status(err.status).json({ error: "Invalid request body." });
  console.error("Request failed", err);
  res.status(500).json({ error: "Unexpected server error." });
};
