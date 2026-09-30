import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { parse as parseCookie } from "cookie";
import { env } from "./env.js";

export const COOKIE_NAME = "peerchat_session";
export interface AuthUser { id: string; email: string; displayName: string }
declare global { namespace Express { interface Request { user?: AuthUser } } }

export function setSession(res: Response, user: AuthUser) {
  const token = jwt.sign(user, env.jwtSecret, { expiresIn: "7d", issuer: "peerchat" });
  res.cookie(COOKIE_NAME, token, { httpOnly: true, secure: env.nodeEnv === "production", sameSite: env.nodeEnv === "production" ? "none" : "lax", domain: env.cookieDomain, path: "/", maxAge: 7 * 24 * 60 * 60 * 1000 });
}

export function readSession(token?: string): AuthUser | null {
  if (!token) return null;
  try { return jwt.verify(token, env.jwtSecret, { issuer: "peerchat" }) as AuthUser; } catch { return null; }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = parseCookie(req.headers.cookie ?? "")[COOKIE_NAME];
  const user = readSession(token);
  if (!user) return res.status(401).json({ error: "Sign in to continue." });
  req.user = user;
  next();
}

export function tokenFromHeader(cookieHeader?: string) {
  return readSession(cookieHeader ? parseCookie(cookieHeader)[COOKIE_NAME] : undefined);
}
