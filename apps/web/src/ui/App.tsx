import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowDownToLine, ArrowLeft, Check, ChevronDown, CircleHelp, File, FilePlus2, Files, Hash, LogOut, MessageCircle, Paperclip, Plus, Search, Send, Settings, ShieldCheck, Users, X } from "lucide-react";
import { allowedUploadMimeTypes, type ChatMessage, type Conversation, type PublicUser, type RtcEnvelope } from "@peerchat/contracts";
import { api, clearSessionToken, setSessionToken } from "../api";
import { PeerMesh } from "../mesh";
import { decodeChunks } from "../transfer";

type Attachment = { id: string; conversationId: string; uploaderId: string; storage: "PEER" | "CLOUDINARY"; name: string; mimeType: string; size: number; createdAt: string; localUrl?: string; progress?: number };
type TimelineEntry = { kind: "message"; item: ChatMessage } | { kind: "attachment"; item: Attachment };
type MeResponse = { user: PublicUser; token?: string };
const bytesLabel = (size: number) => size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
const initial = (name: string) => (name.trim()[0] ?? "?").toUpperCase();

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [conversations, setConversations] = useState<(Conversation & { members: (PublicUser & { role?: string })[]; lastMessage?: ChatMessage | null })[]>([]);
  const [selected, setSelected] = useState<(Conversation & { members: (PublicUser & { role?: string })[] }) | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [searchText, setSearchText] = useState("");
  const [userResults, setUserResults] = useState<PublicUser[]>([]);
  const [compose, setCompose] = useState("");
  const [authError, setAuthError] = useState("");
  const [appError, setAppError] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const meshRef = useRef<PeerMesh | null>(null);
  const selectedRef = useRef<typeof selected>(selected);
  selectedRef.current = selected;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const receiveRef = useRef(new Map<string, { name: string; mimeType: string; size: number; chunks: string[]; expected: number; timeout: number }>());
  const localUrlsRef = useRef<string[]>([]);

  useEffect(() => { void api<MeResponse>("/auth/me").then(({ user }) => setUser(user)).catch(() => {}).finally(() => setAuthLoading(false)); }, []);

  const loadConversations = useCallback(async () => {
    if (!user) return;
    try {
      const data = await api<{ conversations: (Conversation & { members: (PublicUser & { role?: string })[]; lastMessage?: ChatMessage | null })[] }>("/conversations");
      setConversations(data.conversations);
    } catch (error) { setAppError(error instanceof Error ? error.message : "Could not load conversations."); }
  }, [user]);

  useEffect(() => { void loadConversations(); }, [loadConversations]);

  useEffect(() => {
    if (!user) return;
    const mesh = new PeerMesh(user.id, {
      onStatus: setOnline,
      onPresence: (userId, isOnline) => {
        setOnlineUsers((old) => { const next = new Set(old); isOnline ? next.add(userId) : next.delete(userId); return next; });
        const active = selectedRef.current;
        if (isOnline && active?.kind === "GROUP" && !active.memberIds.includes(userId)) {
          void api<{ conversation: any }>(`/conversations/${active.id}`).then(({ conversation }) => setSelected(conversation)).catch(() => {});
        } else if (isOnline && active?.memberIds.includes(userId)) mesh.connectPeers(active.id, [userId]);
      },
      onSocketMessage: (message) => {
        if (selectedRef.current?.id !== message.conversationId) return;
        const latency = Date.now() - new Date(message.createdAt).getTime();
        console.log(`📊 [Metrics] Socket.IO Fallback Latency: ${latency}ms`);
        setMessages((old) => old.some((m) => m.id === message.id) ? old : [...old, message]);
        void loadConversations();
      },
      onAttachment: (attachment) => setAttachments((old) => {
        if (selectedRef.current?.id !== attachment.conversationId) return old;
        const matching = old.find((item) => item.conversationId === attachment.conversationId && item.uploaderId === attachment.uploaderId && item.name === attachment.name && item.size === attachment.size);
        if (!matching) return old.some((item) => item.id === attachment.id) ? old : [...old, attachment];
        return old.map((item) => item === matching ? { ...attachment, localUrl: item.localUrl } : item);
      }),
      onMembers: (conversationId, memberIds) => {
        if (selectedRef.current?.id === conversationId) void api<{ conversation: any }>(`/conversations/${conversationId}`).then(({ conversation }) => setSelected(conversation)).catch(() => {});
        void loadConversations();
        if (selectedRef.current?.id === conversationId) void mesh.reconcile(conversationId, memberIds.filter((memberId) => memberId !== user.id));
      },
      onRevoked: (conversationId, reason) => {
        if (selectedRef.current?.id !== conversationId) return;
        setSelected(null);
        setAppError(reason === "archived" ? "This group has been archived." : "You no longer have access to this group.");
        void loadConversations();
      },
      onEnvelope: (conversationId, fromUserId, envelope) => {
        if (envelope.type === "chat" && envelope.message.senderId === fromUserId && selectedRef.current?.id === conversationId) {
          const latency = Date.now() - new Date(envelope.message.createdAt).getTime();
          console.log(`⚡ [Metrics] WebRTC P2P Latency: ${latency}ms`);
          setMessages((old) => old.some((message) => message.id === envelope.message.id) ? old : [...old, { ...envelope.message, delivery: "P2P" }]);
          void loadConversations();
        }
        if (selectedRef.current?.id !== conversationId) return;
        if (envelope.type === "file-start") {
          const validMime = allowedUploadMimeTypes.includes(envelope.mimeType as typeof allowedUploadMimeTypes[number]);
          if (!validMime || envelope.chunks > 2200 || receiveRef.current.size >= 3) return;
          const transfer = { name: envelope.name, mimeType: envelope.mimeType, size: envelope.size, chunks: [] as string[], expected: envelope.chunks, timeout: 0 };
          transfer.timeout = window.setTimeout(() => receiveRef.current.delete(envelope.transferId), 120_000);
          receiveRef.current.set(envelope.transferId, transfer);
        }
        if (envelope.type === "file-chunk") {
          const transfer = receiveRef.current.get(envelope.transferId);
          if (transfer && envelope.index < transfer.expected) {
            transfer.chunks[envelope.index] = envelope.data;
            window.clearTimeout(transfer.timeout);
            transfer.timeout = window.setTimeout(() => receiveRef.current.delete(envelope.transferId), 120_000);
          }
        }
        if (envelope.type === "file-complete") {
          const transfer = receiveRef.current.get(envelope.transferId);
          if (transfer) {
            if (transfer.chunks.length !== transfer.expected || transfer.chunks.some((chunk) => typeof chunk !== "string")) { window.clearTimeout(transfer.timeout); receiveRef.current.delete(envelope.transferId); setAppError("The peer transfer was incomplete. Try sharing the file again."); return; }
            const bytes = decodeChunks(transfer.chunks);
            if (bytes.byteLength !== transfer.size) { window.clearTimeout(transfer.timeout); receiveRef.current.delete(envelope.transferId); setAppError("The peer transfer did not match its expected file size."); return; }
            const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
            const localUrl = URL.createObjectURL(new Blob([buffer], { type: transfer.mimeType }));
            localUrlsRef.current.push(localUrl);
            setAttachments((old) => [...old, { id: envelope.transferId, conversationId, uploaderId: fromUserId, storage: "PEER", name: transfer.name, mimeType: transfer.mimeType, size: transfer.size, createdAt: new Date().toISOString(), localUrl }]);
            window.clearTimeout(transfer.timeout);
            receiveRef.current.delete(envelope.transferId);
          }
        }
      }
    });
    meshRef.current = mesh;
    return () => { mesh.close(); meshRef.current = null; };
  }, [user]);

  useEffect(() => () => { localUrlsRef.current.forEach((url) => URL.revokeObjectURL(url)); receiveRef.current.forEach((transfer) => window.clearTimeout(transfer.timeout)); }, []);

  useEffect(() => {
    if (!selected || !user || !meshRef.current) return;
    let active = true;
    setMessages([]); setAttachments((old) => { old.forEach((item) => { if (item.localUrl) URL.revokeObjectURL(item.localUrl); }); return []; }); setAppError("");
    const peerIds = selected.memberIds.filter((id) => id !== user.id);
    void meshRef.current.join(selected.id, peerIds);
    void api<{ messages: ChatMessage[]; attachments: Attachment[] }>(`/conversations/${selected.id}/messages`).then((data) => {
      if (!active) return;
      setMessages((old) => [...new Map([...data.messages, ...old].map((message) => [message.id, message])).values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      setAttachments((old) => [...new Map([...data.attachments, ...old].map((attachment) => [attachment.id, attachment])).values()]);
    }).catch((error) => { if (active) setAppError(error.message); });
    return () => { active = false; };
  }, [selected, user]);

  useEffect(() => {
    if (searchText.trim().length < 2) { setUserResults([]); return; }
    const timer = window.setTimeout(() => void api<{ users: PublicUser[] }>(`/users?q=${encodeURIComponent(searchText)}`).then((data) => setUserResults(data.users)).catch(() => setUserResults([])), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  useEffect(() => { if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight; }, [messages, attachments]);

  const timeline = useMemo<TimelineEntry[]>(() => [
    ...messages.map((item): TimelineEntry => ({ kind: "message", item })),
    ...attachments.map((item): TimelineEntry => ({ kind: "attachment", item }))
  ].sort((a, b) => Date.parse(a.item.createdAt) - Date.parse(b.item.createdAt)), [messages, attachments]);

  const conversationTitle = useMemo(() => {
    if (!selected) return "";
    if (selected.kind === "GROUP") return selected.name ?? "Untitled group";
    return selected.members.find((member) => member.id !== user?.id)?.displayName ?? "Direct message";
  }, [selected, user]);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setAuthError(""); setBusy(true);
    const form = new FormData(event.currentTarget);
    try {
      const path = authMode === "login" ? "/auth/login" : "/auth/register";
      const body = authMode === "login" ? { email: form.get("email"), password: form.get("password") } : { email: form.get("email"), password: form.get("password"), displayName: form.get("displayName") };
      const result = await api<MeResponse>(path, { method: "POST", body: JSON.stringify(body) });
      if (result.token) setSessionToken(result.token);
      setUser(result.user);
    } catch (error) { setAuthError(error instanceof Error ? error.message : "Unable to sign in."); }
    finally { setBusy(false); }
  }

  async function signOut() { await api("/auth/logout", { method: "POST" }).catch(() => {}); clearSessionToken(); setUser(null); setSelected(null); setConversations([]); }
  async function createGroup() {
    const name = window.prompt("Name your group"); if (!name) return;
    try { const data = await api<{ conversation: any }>("/conversations/group", { method: "POST", body: JSON.stringify({ name }) }); await loadConversations(); selectConversation(data.conversation); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not create group."); }
  }
  async function startDirect(other: PublicUser) {
    try { const data = await api<{ conversation: any }>(`/conversations/direct/${other.id}`, { method: "POST" }); await loadConversations(); selectConversation(data.conversation); setSearchText(""); setUserResults([]); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not start chat."); }
  }
  function selectConversation(conversation: any) { if (selected && selected.id !== conversation.id) meshRef.current?.leave(selected.id); setGroupMenuOpen(false); setSelected(conversation); setMobileOpen(false); }

  async function sendText(event: FormEvent) {
    event.preventDefault(); const text = compose.trim(); if (!selected || !text || !user) return;
    const conversation = selected;
    const id = crypto.randomUUID();
    const optimistic: ChatMessage = { id, conversationId: conversation.id, senderId: user.id, senderName: user.displayName, text, createdAt: new Date().toISOString(), delivery: "PENDING" };
    const targetIds = conversation.memberIds.filter((memberId) => memberId !== user.id);
    setCompose(""); setAppError("");
    setMessages((old) => [...old, optimistic]);
    const sent = meshRef.current?.send(conversation.id, targetIds, { type: "chat", message: optimistic }) ?? new Set<string>();
    try {
      const { message } = await api<{ message: ChatMessage }>(`/conversations/${conversation.id}/messages`, { method: "POST", body: JSON.stringify({ id, text }) });
      setMessages((old) => old.map((item) => item.id === id ? message : item));
      const fallback = targetIds.filter((id) => !sent.has(id));
      console.info(JSON.stringify({ event: "message.delivery", conversationId: conversation.id, p2pCount: sent.size, socketFallbackCount: fallback.length }));
      if (fallback.length) meshRef.current?.socket.emit("message:fallback", { conversationId: conversation.id, messageId: message.id, toUserIds: fallback });
      void loadConversations();
    } catch (error) {
      setMessages((old) => old.filter((item) => item.id !== id));
      setAppError(error instanceof Error ? error.message : "Message could not be sent.");
      setCompose(text);
    }
  }

  async function uploadToCloudinary(file: File) {
    if (!selected) return;
    const request = { conversationId: selected.id, name: file.name, mimeType: file.type || "application/octet-stream", size: file.size };
    const signed = await api<{ cloudName: string; apiKey: string; timestamp: number; publicId: string; signature: string; type: string; uploadPreset: string; url: string }>("/attachments/sign-upload", { method: "POST", body: JSON.stringify(request) });
    const form = new FormData(); form.append("file", file); form.append("api_key", signed.apiKey); form.append("timestamp", String(signed.timestamp)); form.append("public_id", signed.publicId); form.append("type", signed.type); form.append("upload_preset", signed.uploadPreset); form.append("overwrite", "false"); form.append("signature", signed.signature);
    const uploaded = await fetch(signed.url, { method: "POST", body: form });
    if (!uploaded.ok) throw new Error("Cloudinary upload failed. Try again.");
    const result = await uploaded.json();
    const { attachment } = await api<{ attachment: Attachment }>("/attachments/complete-upload", { method: "POST", body: JSON.stringify({ ...request, publicId: result.public_id }) });
    setAttachments((old) => old.some((item) => item.id === attachment.id) ? old : [...old, attachment]);
  }

  async function sendFile(file?: File) {
    if (!file || !selected || !user) return;
    setAppError(""); setBusy(true);
    try {
      if (file.size <= 0 || file.size > 25 * 1024 * 1024) throw new Error("Choose a non-empty file smaller than 25 MB.");
      if (!allowedUploadMimeTypes.includes((file.type || "application/octet-stream") as typeof allowedUploadMimeTypes[number])) throw new Error("This file type is not supported for sharing.");
      const targets = selected.memberIds.filter((id) => id !== user.id);
      if (!targets.length) throw new Error("Add a member before sharing a file.");
      if (meshRef.current) {
        const result = await meshRef.current.sendFile(selected.id, targets, file, () => {});
        if (!result.failed.length) {
          const { attachment } = await api<{ attachment: Attachment }>("/attachments/peer", { method: "POST", body: JSON.stringify({ conversationId: selected.id, name: file.name, mimeType: file.type || "application/octet-stream", size: file.size }) });
          setAttachments((old) => [...old, attachment]);
          console.info(JSON.stringify({ event: "file.delivery", conversationId: selected.id, mode: "p2p", bytes: file.size, recipientCount: result.sentTo.length }));
          return;
        }
      }
      await uploadToCloudinary(file);
      console.info(JSON.stringify({ event: "file.delivery", conversationId: selected.id, mode: "cloudinary_fallback", bytes: file.size }));
    } catch (error) { setAppError(error instanceof Error ? error.message : "File could not be shared."); }
    finally { setBusy(false); if (fileInputRef.current) fileInputRef.current.value = ""; }
  }

  async function downloadAttachment(attachment: Attachment) {
    if (attachment.localUrl) { const anchor = document.createElement("a"); anchor.href = attachment.localUrl; anchor.download = attachment.name; anchor.click(); return; }
    if (attachment.storage === "PEER") { setAppError("This file was shared peer-to-peer and is only available during the live session."); return; }
    try { const data = await api<{ url: string }>(`/attachments/${attachment.id}/download`); window.open(data.url, "_blank", "noopener,noreferrer"); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Download is unavailable."); }
  }

  async function createInvite() {
    if (!selected) return;
    try { const { code } = await api<{ code: string }>(`/conversations/${selected.id}/invites`, { method: "POST" }); const url = new URL(window.location.href); url.searchParams.set("invite", code); await navigator.clipboard.writeText(url.toString()); window.alert("Invite link copied. It expires in 24 hours."); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not create invite."); }
  }

  async function renameGroup() {
    if (!selected || selected.kind !== "GROUP") return;
    const name = window.prompt("New group name", selected.name ?? ""); if (!name) return;
    try { await api(`/conversations/${selected.id}`, { method: "PATCH", body: JSON.stringify({ name }) }); const updated = await api<{ conversation: any }>(`/conversations/${selected.id}`); setSelected(updated.conversation); await loadConversations(); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not rename group."); }
  }

  async function removeMember(member: PublicUser) {
    if (!selected || !window.confirm(`Remove ${member.displayName} from this group?`)) return;
    try { await api(`/conversations/${selected.id}/members/${member.id}`, { method: "DELETE" }); const updated = await api<{ conversation: any }>(`/conversations/${selected.id}`); setSelected(updated.conversation); await loadConversations(); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not remove member."); }
  }

  async function archiveGroup() {
    if (!selected || !window.confirm("Archive this group? It will disappear from the conversation list.")) return;
    try { await api(`/conversations/${selected.id}`, { method: "PATCH", body: JSON.stringify({ archive: true }) }); meshRef.current?.leave(selected.id); setSelected(null); setGroupMenuOpen(false); await loadConversations(); }
    catch (error) { setAppError(error instanceof Error ? error.message : "Could not archive group."); }
  }

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("invite");
    if (!code || !user) return;
    void api<{ conversationId: string }>(`/invites/${encodeURIComponent(code)}/join`, { method: "POST" }).then(async ({ conversationId }) => { await loadConversations(); const row = await api<{ conversation: any }>(`/conversations/${conversationId}`); selectConversation(row.conversation); const url = new URL(window.location.href); url.searchParams.delete("invite"); history.replaceState({}, "", url); }).catch((error) => setAppError(error.message));
  // Invite redemption is intentionally tied to sign-in and only runs for a URL token.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (authLoading) return <div className="loading-screen"><span className="brand-mark"><MessageCircle size={22} /></span><span>Loading PeerChat…</span></div>;
  if (!user) return <main className="auth-shell"><section className="auth-art"><div className="auth-art-inner"><div className="brand-lockup"><span className="brand-mark"><MessageCircle size={22} /></span><span>peerchat</span></div><div className="art-copy"><span className="eyebrow">A more direct connection</span><h1>Good conversations,<br />without the noise.</h1><p>Bring your people together. Share in real time, peer to peer.</p></div><div className="art-footer"><span className="orbit orbit-one" /><span className="orbit orbit-two" /><span className="orbit orbit-three" /><div className="art-avatar art-a">J</div><div className="art-avatar art-b">M</div><div className="art-avatar art-c">A</div><div className="art-avatar art-d">R</div><div className="art-center"><MessageCircle size={29} /></div></div><div className="art-caption"><span className="status-dot" /> Private by design <span className="caption-separator">·</span> Connected by choice</div></div></section><section className="auth-panel"><form className="auth-form" onSubmit={authenticate}><div className="mobile-brand brand-lockup"><span className="brand-mark"><MessageCircle size={22} /></span><span>peerchat</span></div><span className="eyebrow">{authMode === "login" ? "Welcome back" : "Make it yours"}</span><h2>{authMode === "login" ? "Sign in to PeerChat" : "Create your account"}</h2><p className="muted">{authMode === "login" ? "Your conversations are waiting." : "A better space to stay in touch."}</p>{authMode === "register" && <label>Your name<input name="displayName" required minLength={2} maxLength={40} placeholder="How should we call you?" autoComplete="name" /></label>}<label>Email address<input name="email" type="email" required placeholder="you@example.com" autoComplete="email" /></label><label>Password<input name="password" type="password" required minLength={authMode === "register" ? 10 : 1} placeholder={authMode === "register" ? "At least 10 characters" : "Your password"} autoComplete={authMode === "register" ? "new-password" : "current-password"} /></label>{authError && <div className="inline-error">{authError}</div>}<button className="primary-button auth-submit" disabled={busy}>{busy ? "Please wait…" : authMode === "login" ? "Sign in" : "Create account"}<span>→</span></button><div className="auth-switch">{authMode === "login" ? "New around here?" : "Already have an account?"}<button type="button" onClick={() => { setAuthMode(authMode === "login" ? "register" : "login"); setAuthError(""); }}>{authMode === "login" ? "Create an account" : "Sign in"}</button></div><div className="auth-assurance"><ShieldCheck size={15} /> Protected with secure sessions</div></form><div className="auth-bottom">By continuing, you agree to use PeerChat responsibly.</div></section></main>;

  const filtered = conversations.filter((item) => {
    const label = item.kind === "GROUP" ? item.name : item.members.find((member) => member.id !== user.id)?.displayName;
    return !searchText || userResults.some((entry) => entry.id === label) || (label ?? "").toLowerCase().includes(searchText.toLowerCase());
  });
  const otherMembers = selected?.members.filter((member) => member.id !== user.id) ?? [];

  return <main className={`app-shell ${mobileOpen ? "mobile-list-open" : ""}`}>
    <aside className="sidebar">
      <div className="sidebar-top"><div className="brand-lockup"><span className="brand-mark"><MessageCircle size={19} /></span><span>peerchat</span></div><button className="icon-button muted-icon" title="Settings"><Settings size={18} /></button></div>
      <div className="profile-row"><div className="avatar avatar-self">{initial(user.displayName)}</div><div className="profile-meta"><strong>{user.displayName}</strong><span><i className="status-dot" /> {online ? "Connected" : "Connecting…"}</span></div><button className="icon-button profile-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Account menu"><ChevronDown size={16} /></button>{menuOpen && <div className="profile-dropdown"><button onClick={() => void signOut()}><LogOut size={15} /> Sign out</button></div>}</div>
      <div className="sidebar-heading"><div><span className="eyebrow">Workspace</span><button className="workspace-select">Your conversations <ChevronDown size={14} /></button></div><button className="icon-button add-button" onClick={() => void createGroup()} title="Create a group"><Plus size={18} /></button></div>
      <label className="search-box"><Search size={16} /><input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search people or chats" /><kbd>⌘ K</kbd></label>
      {searchText.trim().length >= 2 && userResults.length > 0 && <div className="people-results"><span className="eyebrow">People</span>{userResults.map((person) => <button key={person.id} onClick={() => void startDirect(person)}><div className="avatar small-avatar">{initial(person.displayName)}</div><span><strong>{person.displayName}</strong><small>{person.email}</small></span><MessageCircle size={15} /></button>)}</div>}
      <div className="conversation-label"><span>MESSAGES</span><button onClick={() => void createGroup()} aria-label="New conversation"><Plus size={15} /></button></div>
      <nav className="conversation-list">{filtered.map((conversation) => { const label = conversation.kind === "GROUP" ? conversation.name ?? "Untitled group" : conversation.members.find((member) => member.id !== user.id)?.displayName ?? "Direct message"; const active = conversation.id === selected?.id; return <button key={conversation.id} className={`conversation-row ${active ? "active" : ""}`} onClick={() => selectConversation(conversation)}><div className={`conversation-avatar ${conversation.kind === "GROUP" ? "group-avatar" : ""}`}>{conversation.kind === "GROUP" ? <Users size={17} /> : initial(label)}</div><span className="conversation-copy"><strong>{label}</strong><small>{conversation.lastMessage?.text ?? (conversation.kind === "GROUP" ? `${conversation.members.length} members` : "Start a conversation")}</small></span><span className="conversation-time">{conversation.lastMessage ? new Date(conversation.lastMessage.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</span></button>; })}{!filtered.length && <div className="empty-conversations">{searchText ? "No matching conversations" : "No conversations yet. Start one above."}</div>}</nav>
      <div className="sidebar-bottom"><div className="network-card"><div className="network-icon"><Files size={17} /></div><div><strong>Peer-to-peer mode</strong><span>Direct when your team is online</span></div><CircleHelp size={15} className="help-icon" /></div><div className="sidebar-footer"><span>PEERCHAT · BETA</span><span className="footer-dot" /></div></div>
    </aside>
    <section className="main-panel">
      {selected ? <>
        <header className="chat-header"><button className="icon-button mobile-back" onClick={() => { meshRef.current?.leave(selected.id); setMobileOpen(true); setSelected(null); }}><ArrowLeft size={19} /></button><div className={`conversation-avatar header-avatar ${selected.kind === "GROUP" ? "group-avatar" : ""}`}>{selected.kind === "GROUP" ? <Users size={18} /> : initial(conversationTitle)}</div><div className="header-title"><div><h1>{conversationTitle}</h1>{selected.kind === "GROUP" ? <span>{selected.members.length} members <span className="caption-separator">·</span> P2P mesh</span> : <span><i className={`status-dot ${onlineUsers.has(otherMembers[0]?.id ?? "") ? "" : "offline-dot"}`} /> {onlineUsers.has(otherMembers[0]?.id ?? "") ? "Online · Direct link may be available" : "Offline · messages will sync"}</span>}</div></div>{selected.kind === "GROUP" && <div className="header-members">{selected.members.slice(0, 4).map((member, index) => <div title={member.displayName} key={member.id} className={`avatar stack-avatar stack-${index}`}>{initial(member.displayName)}</div>)}</div>}<button className="secondary-button invite-button" onClick={() => void createInvite()} disabled={selected.kind !== "GROUP" || selected.members.length >= 4}><Plus size={15} /> Invite</button>{selected.kind === "GROUP" && selected.members.some((member) => member.id === user.id && member.role === "OWNER") && <div className="group-settings-wrap"><button className="icon-button header-more" onClick={() => setGroupMenuOpen(!groupMenuOpen)} title="Group settings"><Settings size={18} /></button>{groupMenuOpen && <div className="group-settings-menu"><button onClick={() => { setGroupMenuOpen(false); void renameGroup(); }}>Rename group</button><div className="settings-menu-label">REMOVE MEMBER</div>{selected.members.filter((member) => member.id !== user.id).map((member) => <button key={member.id} onClick={() => { setGroupMenuOpen(false); void removeMember(member); }}>{member.displayName}</button>)}<button className="danger-menu-item" onClick={() => void archiveGroup()}>Archive group</button></div>}</div>}</header>
      <div className="chat-scroll" id="chat-scroll" ref={chatScrollRef}>
        <div className="day-divider"><span>Today</span></div>
        {timeline.map((entry, index) => {
          if (entry.kind === "attachment") {
            const attachment = entry.item;
            return <article className={`file-row ${attachment.uploaderId === user.id ? "mine" : ""}`} key={`attachment:${attachment.id}`}>
              <div className="message-avatar-space">{attachment.uploaderId !== user.id && <div className="avatar message-avatar">{initial(selected.members.find((member) => member.id === attachment.uploaderId)?.displayName ?? "P")}</div>}</div>
              <button className={`file-card ${attachment.uploaderId === user.id ? "own-file" : ""}`} onClick={() => void downloadAttachment(attachment)}>
                <span className="file-type-icon"><File size={19} /></span>
                <span className="file-info"><strong>{attachment.name}</strong><small>{bytesLabel(attachment.size)} <span>·</span> {attachment.storage === "PEER" ? "Live peer transfer" : "Cloud stored"}</small></span>
                <span className="download-icon">{attachment.localUrl || attachment.storage === "CLOUDINARY" ? <ArrowDownToLine size={17} /> : <span className="ephemeral-tag">Live only</span>}</span>
              </button>
            </article>;
          }
          const message = entry.item;
          const author = selected.members.find((member) => member.id === message.senderId);
          const mine = message.senderId === user.id;
          const previous = timeline[index - 1];
          const grouped = previous?.kind === "message" && previous.item.senderId === message.senderId;
          return <article key={`message:${message.id}`} className={`message-row ${mine ? "mine" : ""} ${grouped ? "grouped-message" : ""}`}>
            <div className="message-avatar-space">{!grouped && <div className={`avatar message-avatar ${mine ? "avatar-self" : ""}`}>{initial(mine ? user.displayName : author?.displayName ?? message.senderName)}</div>}</div>
            <div className="message-body">{!grouped && <div className="message-meta"><strong>{mine ? "You" : author?.displayName ?? message.senderName}</strong><time>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>{message.delivery === "PENDING" && <span className="delivery-p2p">Sending…</span>}{message.delivery === "P2P" && <span className="delivery-p2p"><span className="tiny-dot" /> P2P</span>}</div>}<div className={`message-bubble ${mine ? "own-bubble" : ""}`}>{message.text}</div></div>
          </article>;
        })}
        {!messages.length && !attachments.length && <div className="first-message"><div className="first-icon"><MessageCircle size={23} /></div><span className="eyebrow">A fresh start</span><h2>Say hello to {conversationTitle}.</h2><p>Your messages travel directly between online peers and sync securely for later.</p></div>}
      </div>
        {appError && <div className="toast-error"><span>{appError}</span><button onClick={() => setAppError("")}><X size={15} /></button></div>}
        <div className="compose-wrap"><div className="compose-box"><textarea value={compose} onChange={(e) => setCompose(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendText(e as unknown as FormEvent); } }} placeholder={`Message ${selected.kind === "GROUP" ? "the group" : conversationTitle}…`} rows={1} /><div className="compose-toolbar"><div className="compose-tools"><button className="icon-button" onClick={() => fileInputRef.current?.click()} disabled={busy} title="Attach a file"><Paperclip size={18} /></button><input ref={fileInputRef} type="file" hidden onChange={(e) => void sendFile(e.target.files?.[0])} /><span className="compose-hint">Files up to 25 MB</span></div><div className="send-tools"><span className="send-shortcut">↵ to send</span><button className="send-button" onClick={() => { const form = new Event("submit", { cancelable: true }); void api; if (compose.trim()) void sendText({ preventDefault() {} } as FormEvent); }} disabled={!compose.trim()} aria-label="Send message"><Send size={17} /></button></div></div></div><div className="compose-note"><ShieldCheck size={13} /> Messages are stored securely. Live delivery prefers a direct peer connection.</div></div>
      </> : <div className="welcome-panel"><div className="welcome-illustration"><span className="welcome-ring ring-a" /><span className="welcome-ring ring-b" /><div className="welcome-node node-one">{initial(user.displayName)}</div><div className="welcome-node node-two"><MessageCircle size={22} /></div><div className="welcome-node node-three"><Users size={20} /></div><div className="welcome-node node-four">↗</div><div className="welcome-center"><MessageCircle size={27} /></div><span className="connection-line line-one" /><span className="connection-line line-two" /><span className="connection-line line-three" /></div><span className="eyebrow">Your people, one click away</span><h1>Start a conversation.</h1><p>Pick a message on the left, find someone new, or bring a small group together.</p><div className="welcome-actions"><button className="primary-button" onClick={() => document.querySelector<HTMLInputElement>(".search-box input")?.focus()}><Search size={16} /> Find a person</button><button className="secondary-button" onClick={() => void createGroup()}><Users size={16} /> Create a group</button></div><div className="welcome-foot"><span><span className="tiny-dot" /> 1:1 chats connect peer to peer</span><span><span className="tiny-dot muted-dot" /> Groups support up to 4 members</span></div></div>}
    </section>
  </main>;
}
