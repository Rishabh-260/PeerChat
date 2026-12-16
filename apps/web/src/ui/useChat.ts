import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_FILE_BYTES,
  type Attachment,
  type ChatMessage,
  type Conversation,
  type PublicUser
} from "@peerchat/contracts";
import { api, errorText, post, shareFile } from "../api";
import { PeerMesh } from "../mesh";

export type Message = ChatMessage & { status?: "PENDING" | "FAILED" | "P2P" | "SOCKET" | "SAVED" };
export type Entry = Message | Attachment;
type History = { messages: ChatMessage[]; attachments: Attachment[]; hasMore: boolean };
type Progress = { room: string; name: string; percent?: number };

export function mergeEntries(entries: Entry[], items: Entry[]) {
  const map = new Map(entries.map((item) => [item.id, item]));
  for (const item of items) {
    const old = map.get(item.id);
    if (old && "text" in old && "text" in item && old.status === "P2P" && item.status === "SOCKET") continue;
    map.set(item.id, item);
  }
  return [...map.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function useChat(user: PublicUser) {
  const [chats, setChats] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState("");
  const current = useRef("");
  const [threads, setThreads] = useState<Record<string, Entry[]>>({});
  const [unread, setUnread] = useState<Set<string>>(new Set());
  const [online, setOnline] = useState(false);
  const [peers, setPeers] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [blobs, setBlobs] = useState(new Map<string, Blob>());
  const mesh = useRef<PeerMesh>();
  const version = useRef(0);
  const active = chats.find((c) => c.id === activeId);
  const entries = threads[activeId] ?? [];

  const select = useCallback((id: string) => {
    current.current = id;
    setActiveId(id);
    setError("");
    setUnread((old) => {
      const next = new Set(old);
      next.delete(id);
      return next;
    });
  }, []);

  const reload = useCallback(async () => {
    const request = ++version.current;
    try {
      const data = await api<{ conversations: Conversation[] }>("/conversations");
      if (request !== version.current) return;
      setChats(data.conversations);
      if (current.current && !data.conversations.some((c) => c.id === current.current)) select("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoaded(true);
    }
  }, [select]);

  const receive = useCallback(
    (item: Entry, blob?: Blob) => {
      const room = item.conversationId;
      setThreads((old) => ({ ...old, [room]: mergeEntries(old[room] ?? [], [item]) }));
      const sender = "text" in item ? item.senderId : item.uploaderId;
      if (room !== current.current && sender !== user.id) setUnread((old) => new Set(old).add(room));
      if (blob)
        setBlobs((old) => {
          // Retain recent direct downloads across chat switches, with a session memory bound.
          const next = new Map(old).set(item.id, blob);
          let total = Array.from(next.values()).reduce((sum, file) => sum + file.size, 0);
          for (const [key, file] of next) {
            if (total <= 4 * MAX_FILE_BYTES) break;
            total -= file.size;
            next.delete(key);
          }
          return next;
        });
    },
    [user.id]
  );

  useEffect(() => {
    void reload();
    const client = new PeerMesh({
      onStatus: (connected) => {
        setOnline(connected);
        if (connected) void reload();
      },
      onPeers: setPeers,
      onMessage: (item, status) => receive({ ...item, status }),
      onFile: receive,
      onUpdate: reload,
      onRevoked: ({ conversationId, reason }) => {
        if (current.current === conversationId) {
          select("");
          setError(reason === "archived" ? "This group was archived." : "You were removed from the group.");
        }
        setThreads((old) => {
          const next = { ...old };
          delete next[conversationId];
          return next;
        });
        void reload();
      }
    });
    mesh.current = client;
    return () => {
      client.close();
      mesh.current = undefined;
    };
  }, [receive, reload, select]);

  useEffect(() => {
    setMore(false);
    if (!activeId) return;
    const client = mesh.current!;
    void client.join(activeId);
    return () => client.leave();
  }, [activeId]);

  const historyPage = useCallback(async (room: string, before?: string) => {
    setLoading(true);
    try {
      const query = before ? `?before=${encodeURIComponent(before)}` : "";
      const page = await api<History>(`/conversations/${room}/messages${query}`);
      if (current.current !== room) return;
      setMore(page.hasMore);
      setThreads((old) => ({
        ...old,
        [room]: mergeEntries([...page.messages, ...page.attachments], old[room] ?? [])
      }));
    } catch (e) {
      if (current.current === room) setError(errorText(e));
    } finally {
      if (current.current === room) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (activeId) void historyPage(activeId);
  }, [activeId, online, historyPage]);

  async function sendText(text: string, retry?: Message) {
    if (!active || !text.trim()) return;
    const message: ChatMessage = {
      id: retry?.id ?? crypto.randomUUID(),
      senderId: user.id,
      senderName: user.displayName,
      conversationId: active.id,
      text: text.trim(),
      createdAt: retry?.createdAt ?? new Date().toISOString()
    };
    const targets = active.memberIds.filter((id) => id !== user.id);
    receive({ ...message, status: "PENDING" });
    try {
      const receivedBy = (await mesh.current?.sendMessage(message, targets)) ?? [];
      const result = await post<{ message: ChatMessage }>(`/conversations/${active.id}/messages`, {
        id: message.id,
        text: message.text,
        receivedBy
      });
      receive({
        ...result.message,
        status: targets.length && receivedBy.length === targets.length ? "P2P" : "SAVED"
      });
    } catch {
      receive({ ...message, status: "FAILED" });
    }
  }

  async function sendFile(file: File) {
    if (!active || progress) return;
    const targets = active.memberIds.filter((id) => id !== user.id);
    if (!targets.length) return setError("Invite someone before sharing a file.");
    const info = { room: active.id, name: file.name };
    setError("");
    setProgress(info);
    try {
      const { attachment } = await shareFile(active.id, file, async (id) => {
        let last = -1;
        const direct = await mesh.current?.sendFile(active.id, targets, file, id, (bytes) => {
          const percent = Math.floor((bytes / file.size) * 100);
          if (percent !== last) {
            setProgress({ ...info, percent });
            last = percent;
          }
        });
        if (!direct) {
          if (current.current !== active.id)
            throw new Error("Transfer interrupted when you left the conversation.");
          setProgress(info);
        }
        return Boolean(direct);
      });
      receive(attachment, attachment.storage === "PEER" ? file : undefined);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProgress(undefined);
    }
  }

  function open(chat: Conversation) {
    ++version.current;
    setChats((old) => [chat, ...old.filter((c) => c.id !== chat.id)]);
    select(chat.id);
    void reload();
  }
  function latest(chat: Conversation) {
    const entry = threads[chat.id]?.at(-1);
    if (!entry || (chat.lastMessage && chat.lastMessage.createdAt > entry.createdAt)) return chat.lastMessage;
    return entry;
  }
  const sorted = [...chats].sort((a, b) =>
    (latest(b)?.createdAt ?? b.createdAt).localeCompare(latest(a)?.createdAt ?? a.createdAt)
  );
  return {
    chats: sorted,
    active,
    entries,
    unread,
    online,
    peers,
    loaded,
    loading,
    more,
    progress,
    blobs,
    error,
    setError,
    latest,
    select,
    open,
    reload,
    sendText,
    sendFile,
    loadMore: () => historyPage(activeId, entries.find((item) => "text" in item)?.id)
  };
}

export type ChatState = ReturnType<typeof useChat>;
