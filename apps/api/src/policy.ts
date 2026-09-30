import { allowedUploadMimeTypes } from "@peerchat/contracts";

export const MAX_GROUP_MEMBERS = 4;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_RTC_CHUNK_BYTES = 16 * 1024;
export const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set(allowedUploadMimeTypes);

export function normalizedDirectKey(firstId: string, secondId: string) {
  return [firstId, secondId].sort().join(":");
}

export function isAllowedUpload(mimeType: string, size: number) {
  return size > 0 && size <= MAX_FILE_BYTES && ALLOWED_MIME_TYPES.has(mimeType.toLowerCase());
}
