import { useEffect, useState, type FormEvent } from "react";
import { Archive, ArrowRight, Check, Copy, MessageCircle, Pencil, Search, UserMinus, Users } from "lucide-react";
import { MAX_GROUP_MEMBERS, type Conversation, type PublicUser } from "@peerchat/contracts";
import { api, post, errorText } from "../api";
import { Avatar, Dialog, titleOf } from "./Common";

type Close = { close: () => void };
type Open = { open: (chat: Conversation) => void };

export function NewChat({ group, open, close }: Close & Open & { group: boolean }) {
  const [creating, setCreating] = useState(group);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PublicUser[]>([]);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPeople([]);
    if (creating || query.trim().length < 2) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const data = await api<{ users: PublicUser[] }>(`/users?q=${encodeURIComponent(query.trim())}`, {
          signal: controller.signal
        });
        setPeople(data.users);
      } catch (err) {
        if (!controller.signal.aborted) setError(errorText(err));
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, creating]);

  async function start(userId?: string) {
    setBusy(true);
    setError("");
    try {
      const path = userId ? `/conversations/direct/${userId}` : "/conversations/group";
      const { conversation } = await post<{ conversation: Conversation }>(
        path,
        userId ? undefined : { name: query.trim() }
      );
      open(conversation);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="New conversation" close={close}>
      <div className="tabs">
        {[false, true].map((group) => (
          <button
            key={String(group)}
            disabled={busy}
            aria-pressed={group === creating}
            onClick={() => {
              setCreating(group);
              setQuery("");
              setError("");
            }}
          >
            {group ? <Users /> : <MessageCircle />}
            {group ? "New group" : "Direct chat"}
          </button>
        ))}
      </div>
      {creating ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <label>
            Group name
            <span className="field">
              <Users />
              <input
                autoFocus
                required
                minLength={2}
                maxLength={60}
                value={query}
                placeholder="e.g. Weekend plans"
                onChange={(e) => setQuery(e.target.value)}
              />
            </span>
          </label>
          <p>Groups can have up to four people. You can share an invite link once you create the group.</p>
          <button className="primary" disabled={busy || query.trim().length < 2}>
            Create group
            <ArrowRight />
          </button>
        </form>
      ) : (
        <>
          <span className="field">
            <Search />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setError("");
              }}
              placeholder="Search by name or email"
              aria-label="Find people"
              maxLength={80}
            />
          </span>
          <div className="results">
            {people.map((person) => (
              <button key={person.id} className="person" disabled={busy} onClick={() => void start(person.id)}>
                <Avatar name={person.displayName} />
                <span className="grow">
                  <strong>{person.displayName}</strong>
                  <small>{person.email}</small>
                </span>
                <ArrowRight />
              </button>
            ))}
            {!people.length && (
              <p>
                {query.trim().length < 2
                  ? "Enter at least two characters to find someone."
                  : searching
                    ? "Searching…"
                    : "No matching accounts found."}
              </p>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

export function Join({ code, open, close }: Close & Open & { code: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function join() {
    setBusy(true);
    try {
      const { conversationId } = await post<{ conversationId: string }>(
        `/invites/${encodeURIComponent(code)}/join`
      );
      const { conversation } = await api<{ conversation: Conversation }>(`/conversations/${conversationId}`);
      open(conversation);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Group invitation" close={close}>
      <p>Join this group to see its conversation and share files with the other members.</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button className="primary wide" onClick={() => void join()} disabled={busy}>
        <Users />
        Join group
      </button>
    </Dialog>
  );
}

type Details = { chat: Conversation; me: string; reload: () => Promise<void>; peers: string[] };
export function DetailsDialog({ chat, me, close, reload, peers }: Close & Details) {
  const group = chat.kind === "GROUP";
  const owner = chat.members.some((person) => person.id === me && person.role === "OWNER");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<"archive" | PublicUser>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/conversations/${chat.id}`;
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function invite() {
    const { code } = await post<{ code: string }>(path + "/invites");
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("invite", code);
    setLink(url.href);
  }
  async function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name");
    await run(async () => {
      await post(path, { name }, "PATCH");
      setEditing(false);
      await reload();
    });
  }
  async function apply() {
    if (!confirm) return;
    if (confirm === "archive") {
      await post(path, { archive: true }, "PATCH");
      close();
    } else {
      await api(`${path}/members/${confirm.id}`, { method: "DELETE" });
      setConfirm(undefined);
    }
    await reload();
  }
  const full = chat.members.length >= MAX_GROUP_MEMBERS;
  return (
    <Dialog title={group ? "Group details" : "Chat details"} close={close}>
      {confirm ? (
        <>
          <p>
            {confirm === "archive"
              ? "Archive this group for everyone? It will disappear from all members’ chat lists."
              : `Remove ${confirm.displayName} from the group? They will lose access to this conversation.`}
          </p>
          <div className="actions">
            <button className="secondary" onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button className="primary danger" disabled={busy} onClick={() => void run(apply)}>
              {confirm === "archive" ? "Archive group" : "Remove member"}
            </button>
          </div>
        </>
      ) : (
        <>
          {editing ? (
            <form onSubmit={rename}>
              <label>
                Group name
                <span className="field">
                  <input
                    name="name"
                    autoFocus
                    defaultValue={chat.name ?? ""}
                    required
                    minLength={2}
                    maxLength={60}
                  />
                </span>
              </label>
              <div className="actions">
                <button type="button" className="secondary" onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <button className="primary" disabled={busy}>
                  Save changes
                </button>
              </div>
            </form>
          ) : (
            group && (
              <div className="person">
                <Avatar name="" group />
                <span className="grow">
                  <strong>{titleOf(chat, me)}</strong>
                  <small>
                    {chat.members.length} of {MAX_GROUP_MEMBERS} members
                  </small>
                </span>
                {owner && (
                  <button className="icon" title="Rename group" onClick={() => setEditing(true)}>
                    <Pencil />
                  </button>
                )}
              </div>
            )
          )}
          <div>
            {chat.members
              .filter((member) => group || member.id !== me)
              .map((person) => (
                <div key={person.id} className="person">
                  <Avatar name={person.displayName} />
                  <span className="grow">
                    <strong>
                      {person.displayName} {person.id === me ? "(you)" : ""}
                    </strong>
                    <small>{person.email}</small>
                  </span>
                  {person.role === "OWNER" ? (
                    <small>Owner</small>
                  ) : (
                    peers.includes(person.id) && <small className="green">P2P</small>
                  )}
                  {owner && person.id !== me && (
                    <button
                      className="icon destructive"
                      title={`Remove ${person.displayName}`}
                      onClick={() => setConfirm(person)}
                    >
                      <UserMinus />
                    </button>
                  )}
                </div>
              ))}
          </div>
          {owner &&
            !full &&
            (link ? (
              <div className="invite">
                <span className="field">
                  <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
                  <button
                    className="icon"
                    title="Copy invite link"
                    onClick={() =>
                      void run(async () => {
                        await navigator.clipboard.writeText(link);
                        setCopied(true);
                      })
                    }
                  >
                    {copied ? <Check /> : <Copy />}
                  </button>
                </span>
                <small>{copied ? "Copied! " : ""}Single-use link · Expires in 24 hours</small>
              </div>
            ) : (
              <button disabled={busy} className="primary" onClick={() => void run(invite)}>
                <Users />
                Create invite link
              </button>
            ))}
          {owner && (
            <button className="destructive" onClick={() => setConfirm("archive")}>
              <Archive />
              Archive group
            </button>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
