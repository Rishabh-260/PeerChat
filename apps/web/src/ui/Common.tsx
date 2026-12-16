import { useEffect, useRef, type PropsWithChildren } from "react";
import { Users, X, Network, FileUp, MessagesSquare } from "lucide-react";
import type { Conversation } from "@peerchat/contracts";

export function Brand() {
  return (
    <div className="brand">
      <img src="/mark.svg" alt="" width="39" height="39" />
      PeerChat
    </div>
  );
}

export function titleOf(chat: Conversation, me: string) {
  return chat.name ?? chat.members.find((member) => member.id !== me)?.displayName ?? "Direct chat";
}

export function Avatar({ name, group = false }: { name: string; group?: boolean }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const color = Array.from(name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5;
  return (
    <span className={`avatar ${group ? "group" : "tone-" + color}`} aria-hidden="true">
      {group ? <Users size="52%" /> : initials}
    </span>
  );
}

export function Dialog({ title, close, children }: PropsWithChildren<{ title: string; close: () => void }>) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button className="icon" onClick={close} aria-label="Close">
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function About({ close }: { close: () => void }) {
  return (
    <Dialog close={close} title="How PeerChat works">
      <div className="explanation">
        <Network />
        <div>
          <h3>Direct when connected</h3>
          <p>
            Open the same chat to connect through WebRTC. If a peer doesn’t confirm a message, PeerChat sends it
            through the server.
          </p>
        </div>
        <MessagesSquare />
        <div>
          <h3>Small groups, saved history</h3>
          <p>
            Chat one-on-one or invite up to three people to a group. Text is saved on the server so you can catch up
            later.
          </p>
        </div>
        <FileUp />
        <div>
          <h3>Files up to 25 MB</h3>
          <p>
            Direct files are temporary. Download them before leaving your session. If a peer is unavailable,
            PeerChat uses cloud storage when configured.
          </p>
        </div>
      </div>
    </Dialog>
  );
}

export function timeLabel(date: string) {
  return new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function dayLabel(date: string) {
  const then = new Date(date);
  const today = new Date();
  if (then.toDateString() === today.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  if (then.toDateString() === today.toDateString()) return "Yesterday";
  return then.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
export function fileSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
