import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CircleHelp,
  LogOut,
  MessageCirclePlus,
  MoreHorizontal,
  Search,
  SquarePen,
  Users,
  X
} from "lucide-react";
import type { Conversation, PublicUser } from "@peerchat/contracts";
import { About, Avatar, Brand, dayLabel, Dialog, timeLabel, titleOf } from "./Common";
import { Join, NewChat } from "./Dialogs";
import { Thread } from "./Thread";
import { useChat } from "./useChat";

export function Workspace({ user, signOut }: { user: PublicUser; signOut: () => void }) {
  const chat = useChat(user);
  const [invite, setInvite] = useState(new URLSearchParams(location.search).get("invite"));
  const [panel, setPanel] = useState<"account" | "help" | "direct" | "group">();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        search.current?.focus();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function close() {
    if (invite) {
      const url = new URL(location.href);
      url.searchParams.delete("invite");
      history.replaceState(null, "", url);
      setInvite(null);
    }
    setPanel(undefined);
  }
  function open(room: Conversation) {
    close();
    setQuery("");
    setFilter("All");
    chat.open(room);
  }
  const visible = chat.chats.filter((room) => {
    const matches = filter === "All" || room.kind === (filter === "Direct" ? "DIRECT" : "GROUP");
    return matches && titleOf(room, user.id).toLowerCase().includes(query.trim().toLowerCase());
  });

  return (
    <main className={`workspace ${chat.active ? "in-chat" : ""}`}>
      <aside className="sidebar">
        <div className="rail-top">
          <Brand />
          <button className="icon" title="How PeerChat works" onClick={() => setPanel("help")}>
            <CircleHelp />
          </button>
        </div>
        <div className="rail-content">
          <div className="row">
            <h1>Chats</h1>
            <button className="icon new-chat" title="New conversation" onClick={() => setPanel("direct")}>
              <SquarePen />
            </button>
          </div>
          <label className="field search">
            <Search />
            <input
              type="search"
              ref={search}
              placeholder="Search chats"
              aria-label="Search chats"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {!query && <kbd>{navigator.platform.includes("Mac") ? "⌘" : "Ctrl"} K</kbd>}
          </label>
          <nav aria-label="Filter chats">
            {["All", "Direct", "Groups"].map((name) => (
              <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
                {name}
              </button>
            ))}
          </nav>
        </div>
        <div className="chat-list">
          {visible.map((room) => {
            const title = titleOf(room, user.id);
            const latest = chat.latest(room);
            const date = latest?.createdAt ?? room.createdAt;
            const time =
              dayLabel(date) === "Today"
                ? timeLabel(date)
                : new Date(date).toLocaleDateString([], { month: "short", day: "numeric" });
            return (
              <button
                className="person"
                key={room.id}
                aria-current={chat.active?.id === room.id}
                onClick={() => chat.select(room.id)}
              >
                <Avatar name={title} group={room.kind === "GROUP"} />
                <span className="grow">
                  <strong>{title}</strong>
                  <small>
                    {latest
                      ? "text" in latest
                        ? latest.text
                        : latest.name
                      : room.kind === "GROUP"
                        ? `${room.members.length} of 4 members`
                        : "Start a conversation"}
                  </small>
                </span>
                <span className="when">
                  <time>{time}</time>
                  {chat.unread.has(room.id) && <i aria-label="Unread messages" />}
                </span>
              </button>
            );
          })}
          {!visible.length && (
            <div className="list-empty">
              {!chat.loaded ? (
                "Loading chats…"
              ) : query ? (
                "No matching chats"
              ) : (
                <>
                  <MessageCirclePlus />
                  <strong>{filter === "Groups" ? "No groups yet" : "No chats yet"}</strong>
                  <button className="link" onClick={() => setPanel(filter === "Groups" ? "group" : "direct")}>
                    {filter === "Groups" ? "Create a group" : "Start a conversation"}
                    <ArrowRight />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <button className="person account" onClick={() => setPanel("account")} title="Account">
          <Avatar name={user.displayName} />
          <span className="grow">
            <strong>{user.displayName}</strong>
            <small>
              <i className={chat.online ? "dot" : "dot away"} />
              {chat.online ? "Connected" : "Connecting…"}
            </small>
          </span>
          <MoreHorizontal />
        </button>
      </aside>
      {chat.active ? (
        <Thread key={chat.active.id} room={chat.active} user={user} chat={chat} />
      ) : (
        <section className="welcome">
          <div className="postcard"></div>
          <h2>Start a conversation</h2>
          <p>Find someone on PeerChat or bring up to four people together in a group.</p>
          <div className="actions">
            <button className="primary" onClick={() => setPanel("direct")}>
              <SquarePen />
              New chat
            </button>
            <button className="secondary" onClick={() => setPanel("group")}>
              <Users />
              New group
            </button>
          </div>
        </section>
      )}
      {chat.error && (
        <div role="alert" className="toast">
          {chat.error}
          <button className="icon" aria-label="Dismiss" onClick={() => chat.setError("")}>
            <X />
          </button>
        </div>
      )}
      {invite && <Join code={invite} open={open} close={close} />}
      {(panel === "direct" || panel === "group") && <NewChat group={panel === "group"} open={open} close={close} />}
      {panel === "account" && (
        <Dialog title="Your account" close={close}>
          <div className="person">
            <Avatar name={user.displayName} />
            <span className="grow">
              <strong>{user.displayName}</strong>
              <small>{user.email}</small>
            </span>
          </div>
          <button className="secondary" onClick={signOut}>
            <LogOut />
            Sign out
          </button>
        </Dialog>
      )}
      {panel === "help" && <About close={close} />}
    </main>
  );
}
