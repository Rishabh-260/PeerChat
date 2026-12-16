import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Check,
  CheckCheck,
  Cloud,
  Download,
  FileText,
  Files,
  Info,
  Paperclip,
  Plus,
  Radio,
  RotateCw,
  Send
} from "lucide-react";
import {
  allowedUploadMimeTypes,
  MAX_GROUP_MEMBERS,
  type PublicUser,
  type Conversation,
  type Attachment
} from "@peerchat/contracts";
import { downloadFile, errorText } from "../api";
import { Avatar, dayLabel, Dialog, fileSize, timeLabel, titleOf } from "./Common";
import { DetailsDialog } from "./Dialogs";
import type { ChatState, Entry } from "./useChat";

type Props = { room: Conversation; user: PublicUser; chat: ChatState };
const sender = (item: Entry) => ("text" in item ? item.senderId : item.uploaderId);

function FileCard({ file, chat }: { file: Attachment; chat: ChatState }) {
  const blob = chat.blobs.get(file.id);
  const available = blob || file.storage === "CLOUDINARY";
  const [error, setError] = useState("");
  return (
    <div>
      <button
        className="file-card"
        disabled={!available}
        onClick={() => {
          setError("");
          void downloadFile(file, blob).catch((err) => setError(errorText(err)));
        }}
      >
        <FileText />
        <span className="grow">
          <strong>{file.name}</strong>
          <small>
            {fileSize(file.size)} ·{" "}
            {file.storage === "CLOUDINARY" ? "Cloud file" : blob ? "Session only" : "Expired · Ask to resend"}
          </small>
        </span>
        {available && <Download />}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Thread({ room, user, chat }: Props) {
  const [panel, setPanel] = useState<"info" | "files">();
  const { entries, progress, peers } = chat;
  const title = titleOf(room, user.id);
  const group = room.kind === "GROUP";
  const canInvite =
    group &&
    room.members.length < MAX_GROUP_MEMBERS &&
    room.members.some((person) => person.id === user.id && person.role === "OWNER");
  const files = entries.filter((entry): entry is Attachment => "storage" in entry);
  const direct = room.memberIds.length > 1 && room.memberIds.every((id) => id === user.id || peers.includes(id));
  const [draft, setDraft] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);
  const previousHeight = useRef(0);
  const last = entries.at(-1);
  useLayoutEffect(() => {
    const box = scroller.current!;
    if (previousHeight.current) {
      box.scrollTop += box.scrollHeight - previousHeight.current;
      previousHeight.current = 0;
    } else if (atBottom.current || (last && sender(last) === user.id)) box.scrollTop = box.scrollHeight;
  }, [entries.length, last?.id]);
  useLayoutEffect(() => {
    const node = input.current!;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [draft]);

  function submit() {
    if (!draft.trim()) return;
    void chat.sendText(draft);
    setDraft("");
    input.current?.focus();
  }

  return (
    <section className="thread">
      <header className="thread-top">
        <button className="icon back" aria-label="Back to chats" onClick={() => chat.select("")}>
          <ArrowLeft />
        </button>
        <Avatar name={title} group={group} />
        <div className="grow">
          <h2>{title}</h2>
          <div className="connection">
            {group && <span>{room.members.length} of 4 members · </span>}
            {direct ? (
              <span className="green">
                <Radio />
                Peer-to-peer
              </span>
            ) : !chat.online ? (
              "Reconnecting…"
            ) : peers.length ? (
              `${peers.length} of ${room.members.length - 1} peers connected`
            ) : (
              "Server sync"
            )}
          </div>
        </div>
        {canInvite && (
          <button className="secondary invite-button" onClick={() => setPanel("info")}>
            <Plus />
            Invite
          </button>
        )}
        <button className="icon" title="Shared files" onClick={() => setPanel("files")}>
          <Files />
        </button>
        <button className="icon" title="Chat details" onClick={() => setPanel("info")}>
          <Info />
        </button>
      </header>
      <div
        className="history"
        ref={scroller}
        onScroll={(e) => {
          const node = e.currentTarget;
          atBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
      >
        {chat.more && (
          <button
            className="earlier link"
            disabled={chat.loading}
            onClick={() => {
              previousHeight.current = scroller.current!.scrollHeight;
              void chat.loadMore();
            }}
          >
            <ArrowUp />
            {chat.loading ? "Loading…" : "Earlier messages"}
          </button>
        )}
        {!entries.length && (
          <div className="start">
            {chat.loading ? (
              <p>Loading messages…</p>
            ) : (
              <>
                <Avatar name={title} group={group} />
                <h3>{title}</h3>
                <p>
                  {canInvite && room.members.length === 1
                    ? "Share an invite link to bring people into this group."
                    : "Send a message or attach a file to get started."}
                </p>
                {canInvite && room.members.length === 1 && (
                  <button className="primary" onClick={() => setPanel("info")}>
                    <Plus />
                    Invite people
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {entries.map((entry, index) => {
          const id = sender(entry);
          const mine = id === user.id;
          const name =
            room.members.find((m) => m.id === id)?.displayName ??
            ("text" in entry ? entry.senderName : "Former member");
          const previous = entries[index - 1];
          const day = dayLabel(entry.createdAt);
          const newDay = !previous || dayLabel(previous.createdAt) !== day;
          const grouped =
            !newDay &&
            sender(previous) === id &&
            Date.parse(entry.createdAt) - Date.parse(previous.createdAt) < 120000;
          return (
            <div key={entry.id}>
              {newDay && (
                <div className="date">
                  <span>{day}</span>
                </div>
              )}
              <article className={`message ${mine ? "mine" : ""} ${grouped ? "grouped" : ""}`}>
                {!mine && !grouped && <Avatar name={name} />}
                <div className="message-content">
                  {!mine && group && !grouped && <strong>{name}</strong>}
                  {"text" in entry ? (
                    <div className="bubble">{entry.text}</div>
                  ) : (
                    <FileCard file={entry} chat={chat} />
                  )}
                  <div className="meta">
                    <time>{timeLabel(entry.createdAt)}</time>
                    {"text" in entry &&
                      (entry.status === "FAILED" ? (
                        <button className="destructive" onClick={() => void chat.sendText(entry.text, entry)}>
                          <RotateCw />
                          Not saved · Retry
                        </button>
                      ) : entry.status === "PENDING" ? (
                        "Saving…"
                      ) : entry.status === "P2P" ? (
                        <span className="direct">{mine && <CheckCheck />}P2P</span>
                      ) : mine ? (
                        <span title="Saved to history">
                          <Check />
                        </span>
                      ) : entry.status === "SOCKET" ? (
                        <span title="Via Socket.IO">
                          <Cloud />
                        </span>
                      ) : null)}
                  </div>
                </div>
              </article>
            </div>
          );
        })}
      </div>
      <div className="composer">
        {progress?.room === room.id && (
          <label className="progress">
            <span>
              {progress.name} · {progress.percent === undefined ? "Uploading…" : `${progress.percent}%`}
            </span>
            <progress value={progress.percent} max="100" />
          </label>
        )}
        <div className="compose-row">
          <button
            className="icon"
            disabled={!!progress}
            title="Attach a file up to 25 MB"
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip />
          </button>
          <input
            hidden
            type="file"
            ref={fileInput}
            accept={allowedUploadMimeTypes.join(",")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void chat.sendFile(file);
              e.target.value = "";
            }}
          />
          <textarea
            ref={input}
            rows={1}
            maxLength={4000}
            placeholder="Write a message…"
            aria-label="Message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button className="icon send" disabled={!draft.trim()} aria-label="Send message" onClick={submit}>
            <Send />
          </button>
        </div>
        <div className="hint">
          <span>
            {direct
              ? "Direct files are available this session only."
              : "Files use cloud storage when peers are unavailable."}
          </span>
          <span>25 MB max</span>
        </div>
      </div>
      {panel === "info" && (
        <DetailsDialog
          chat={room}
          me={user.id}
          peers={peers}
          reload={chat.reload}
          close={() => setPanel(undefined)}
        />
      )}
      {panel === "files" && (
        <Dialog title="Shared files" close={() => setPanel(undefined)}>
          {files.length ? (
            <div className="file-list">
              {files.reverse().map((file) => (
                <FileCard key={file.id} file={file} chat={chat} />
              ))}
            </div>
          ) : (
            <p>No files have been shared here yet.</p>
          )}
        </Dialog>
      )}
    </section>
  );
}
