import { fileSchema, type Attachment } from "@peerchat/contracts";
export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000";
const SESSION_TOKEN_KEY = "peerchat_session_token";

export function getSessionToken() {
  return sessionStorage.getItem(SESSION_TOKEN_KEY);
}
export function setSessionToken(token: string) {
  sessionStorage.setItem(SESSION_TOKEN_KEY, token);
}
export function clearSessionToken() {
  sessionStorage.removeItem(SESSION_TOKEN_KEY);
}
export function errorText(err: unknown) {
  if (err instanceof TypeError) return "Couldn’t reach the server. Check your connection and try again.";
  return err instanceof Error ? err.message : "Something went wrong. Please try again.";
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getSessionToken();
  const response = await fetch(`${API_URL}/api${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers
    }
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && token && token === getSessionToken())
      window.dispatchEvent(new Event("session-expired"));
    if (response.status === 429) throw new Error("Too many attempts. Please try again later.");
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return body as T;
}

export function post<T>(path: string, data?: unknown, method = "POST") {
  return api<T>(path, { method, body: JSON.stringify(data) });
}

export async function shareFile(conversationId: string, file: File, sendDirect: (id: string) => Promise<boolean>) {
  const parsed = fileSchema.safeParse({ name: file.name, mimeType: file.type, size: file.size });
  if (!parsed.success) throw new Error("Choose a supported, nonempty file up to 25 MB.");
  const metadata = { conversationId, ...parsed.data };
  const id = crypto.randomUUID();
  if (await sendDirect(id)) return post<{ attachment: Attachment }>("/attachments/peer", { ...metadata, id });

  const signed = await post<{
    apiKey: string;
    timestamp: number;
    publicId: string;
    type: string;
    uploadPreset: string;
    signature: string;
    url: string;
  }>("/attachments/sign-upload", metadata);
  const form = new FormData();
  form.append("file", file);
  const fields = {
    api_key: signed.apiKey,
    timestamp: String(signed.timestamp),
    public_id: signed.publicId,
    type: signed.type,
    upload_preset: signed.uploadPreset,
    overwrite: "false",
    signature: signed.signature
  };
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const upload = await fetch(signed.url, { method: "POST", body: form });
  if (!upload.ok) throw new Error("Upload failed. Try again.");
  return post<{ attachment: Attachment }>("/attachments/complete-upload", {
    ...metadata,
    id,
    publicId: signed.publicId
  });
}

export async function downloadFile(file: Attachment, blob?: Blob) {
  const link = document.createElement("a");
  link.download = file.name;
  link.href = blob
    ? URL.createObjectURL(blob)
    : (await api<{ url: string }>(`/attachments/${file.id}/download`)).url;
  link.click();
  if (blob) setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
