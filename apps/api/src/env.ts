import "dotenv/config";

export const env = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? "development",
  jwtSecret: process.env.JWT_SECRET ?? "local-only-change-me",
  clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,
  cloudName: process.env.CLOUDINARY_CLOUD_NAME ?? "",
  cloudKey: process.env.CLOUDINARY_API_KEY ?? "",
  cloudSecret: process.env.CLOUDINARY_API_SECRET ?? "",
  cloudFolder: process.env.CLOUDINARY_FOLDER ?? "peerchat",
  cloudUploadPreset: process.env.CLOUDINARY_UPLOAD_PRESET ?? "",
  stunUrls: (process.env.STUN_URLS ?? "stun:stun.l.google.com:19302").split(",").filter(Boolean),
  turnUrls: (process.env.TURN_URLS ?? "").split(",").filter(Boolean),
  turnSharedSecret: process.env.TURN_SHARED_SECRET ?? ""
};
