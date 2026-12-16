import { Router } from "express";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  attachmentRequestSchema,
  attachmentSchema,
  peerAttachmentSchema,
  MAX_FILE_BYTES
} from "@peerchat/contracts";
import { prisma, asAttachment, membersOf } from "./db.js";
import { ApiError } from "./policy.js";
import { cloudinary, cloudinaryReady } from "./cloudinary.js";
import { env } from "./env.js";
import { realtime, route } from "./http.js";
import { userRoom } from "./socket.js";

export const attachments = Router();
const folder = (id: string) => `${env.cloudFolder}/${id}/`;

function requireStorage() {
  if (!cloudinaryReady)
    throw new ApiError(503, "File storage is unavailable. Have everyone open this chat for a direct transfer.");
}

attachments.post(
  "/sign-upload",
  route(async (req, res) => {
    const { conversationId } = attachmentRequestSchema.parse(req.body);
    await membersOf(conversationId, req.user!.id);
    requireStorage();
    if (!env.cloudUploadPreset) throw new ApiError(503, "A size-limited upload preset is required.");
    const timestamp = Math.floor(Date.now() / 1000);
    const publicId = folder(conversationId) + randomUUID();
    const params = {
      timestamp,
      public_id: publicId,
      type: "authenticated",
      overwrite: false,
      upload_preset: env.cloudUploadPreset
    };
    const signature = cloudinary.utils.api_sign_request(params, env.cloudSecret);
    res.json({
      apiKey: env.cloudKey,
      timestamp,
      publicId,
      signature,
      type: params.type,
      uploadPreset: env.cloudUploadPreset,
      maxBytes: MAX_FILE_BYTES,
      url: `https://api.cloudinary.com/v1_1/${env.cloudName}/raw/upload`
    });
  })
);

attachments.post(
  ["/peer", "/complete-upload"],
  route(async (req, res) => {
    const data = req.path === "/peer" ? peerAttachmentSchema.parse(req.body) : attachmentSchema.parse(req.body);
    const uploaderId = req.user!.id;
    const members = await membersOf(data.conversationId, uploaderId);
    if ("publicId" in data) {
      requireStorage();
      if (!data.publicId.startsWith(folder(data.conversationId))) throw new ApiError(400, "Invalid file location.");
      const asset = await cloudinary.api.resource(data.publicId, { resource_type: "raw", type: "authenticated" });
      if (asset.type !== "authenticated" || asset.bytes !== data.size)
        throw new ApiError(400, "Uploaded file metadata did not match.");
    }
    const row = await prisma.attachment.create({
      data: { ...data, uploaderId, storage: "publicId" in data ? "CLOUDINARY" : "PEER" }
    });
    const attachment = asAttachment(row);
    realtime(req).to(members.map(userRoom)).emit("attachment:new", attachment);
    res.status(201).json({ attachment });
  })
);

attachments.get(
  "/:id/download",
  route(async (req, res) => {
    const file = await prisma.attachment.findUnique({ where: { id: req.params.id! } });
    if (!file) throw new ApiError(404, "Attachment not found.");
    await membersOf(file.conversationId, req.user!.id);
    if (!file.publicId) throw new ApiError(410, "This file was shared directly. Ask the sender to share it again.");
    requireStorage();
    const format = path.extname(file.name).slice(1) || "bin";
    const url = cloudinary.utils.private_download_url(file.publicId, format, {
      resource_type: "raw",
      type: "authenticated",
      expires_at: Math.floor(Date.now() / 1000) + 300
    });
    res.json({ url, expiresInSeconds: 300 });
  })
);
