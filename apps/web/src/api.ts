const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000";
const SESSION_TOKEN_KEY = "peerchat_session_token";

export function getSessionToken() { return sessionStorage.getItem(SESSION_TOKEN_KEY); }
export function setSessionToken(token: string) { sessionStorage.setItem(SESSION_TOKEN_KEY, token); }
export function clearSessionToken() { sessionStorage.removeItem(SESSION_TOKEN_KEY); }

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getSessionToken();
  const response = await fetch(`${API_URL}/api${path}`, { ...init, headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body as T;
}

export { API_URL };
