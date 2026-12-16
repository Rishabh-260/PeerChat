import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CircleHelp, Eye, EyeOff, LockKeyhole, Mail, UserRound } from "lucide-react";
import type { PublicUser } from "@peerchat/contracts";
import { api, clearSessionToken, errorText, getSessionToken, post, setSessionToken } from "../api";
import { Brand, About } from "./Common";
import { Workspace } from "./Workspace";

export default function App() {
  const [user, setUser] = useState<PublicUser>();
  const [checking, setChecking] = useState(Boolean(getSessionToken()));
  const [notice, setNotice] = useState("");
  function signOut() {
    clearSessionToken();
    setUser(undefined);
  }
  useEffect(() => {
    const expire = () => {
      signOut();
      setNotice("Your session expired. Please sign in again.");
    };
    window.addEventListener("session-expired", expire);
    const controller = new AbortController();
    if (getSessionToken())
      api<{ user: PublicUser }>("/auth/me", { signal: controller.signal })
        .then(({ user }) => setUser(user))
        .catch(() => {
          if (!controller.signal.aborted && getSessionToken())
            setNotice("Couldn’t restore your session. Try signing in again.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setChecking(false);
        });
    return () => {
      controller.abort();
      window.removeEventListener("session-expired", expire);
    };
  }, []);
  if (checking)
    return (
      <main className="loading">
        <Brand />
      </main>
    );
  if (user)
    return (
      <Workspace
        user={user}
        signOut={() => {
          setNotice("");
          signOut();
        }}
      />
    );
  return <Auth notice={notice} signedIn={setUser} />;
}

function Auth({ signedIn, notice }: { signedIn: (user: PublicUser) => void; notice: string }) {
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const invited = new URLSearchParams(location.search).has("invite");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      const { user, token } = await post<{ user: PublicUser; token: string }>(
        register ? "/auth/register" : "/auth/login",
        data
      );
      setSessionToken(token);
      signedIn(user);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <section className="scenery" aria-label="PeerChat">
        <div>
          <h1>
            Chat directly.
            <br />
            Share freely.
          </h1>
          <p>Peer-to-peer messaging and file sharing for you and your inner circle.</p>
        </div>
      </section>
      <section className="auth-panel">
        <div className="auth-content">
          <Brand />
          <h2>{register ? "Create your account" : "Welcome back"}</h2>
          <p className="subtle">
            {invited
              ? "Continue to join your group on PeerChat."
              : register
                ? "Sign up to start chatting and sharing files."
                : "Sign in to continue to PeerChat."}
          </p>
          <form onSubmit={submit}>
            {register && (
              <label>
                Display name
                <span className="field">
                  <UserRound />
                  <input
                    required
                    name="displayName"
                    placeholder="Your name"
                    autoComplete="name"
                    minLength={2}
                    maxLength={40}
                  />
                </span>
              </label>
            )}
            <label>
              Email address
              <span className="field">
                <Mail />
                <input
                  required
                  name="email"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  maxLength={254}
                />
              </span>
            </label>
            <label>
              Password
              <span className="field">
                <LockKeyhole />
                <input
                  required
                  name="password"
                  type={visible ? "text" : "password"}
                  minLength={register ? 10 : 1}
                  maxLength={128}
                  autoComplete={register ? "new-password" : "current-password"}
                  placeholder={register ? "At least 10 characters" : "Enter your password"}
                />
                <button
                  type="button"
                  className="icon"
                  aria-label={visible ? "Hide password" : "Show password"}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </button>
              </span>
            </label>
            {(error || notice) && (
              <p className="error" role="alert">
                {error || notice}
              </p>
            )}
            <button disabled={busy} className="primary">
              {busy ? "Please wait…" : register ? "Create account" : "Sign in"}
              <ArrowRight />
            </button>
          </form>
          <p className="switch">
            {register ? "Already have an account?" : "Don’t have an account?"}{" "}
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                setRegister(!register);
                setError("");
                setVisible(false);
              }}
            >
              {register ? "Sign in" : "Create account"}
            </button>
          </p>
        </div>
        <button className="help" onClick={() => setHelp(true)}>
          <CircleHelp /> How PeerChat works
        </button>
        {help && <About close={() => setHelp(false)} />}
      </section>
    </main>
  );
}
