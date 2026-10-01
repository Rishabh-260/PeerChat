import type { ChatMessage, RtcEnvelope, SignalingPayload } from "@peerchat/contracts";
import { rtcEnvelopeSchema } from "@peerchat/contracts";
import { io, type Socket } from "socket.io-client";
import { API_URL, getSessionToken } from "./api";
import { encodeBytes } from "./transfer";

type Peer = { pc: RTCPeerConnection; channel?: RTCDataChannel; conversationId: string; userId: string; pendingCandidates: RTCIceCandidateInit[] };
type AttachmentNotice = { id: string; conversationId: string; uploaderId: string; storage: "PEER" | "CLOUDINARY"; name: string; mimeType: string; size: number; createdAt: string };
type Callbacks = { onEnvelope: (conversationId: string, fromUserId: string, envelope: RtcEnvelope) => void; onPresence: (userId: string, online: boolean) => void; onSocketMessage: (message: ChatMessage) => void; onAttachment: (attachment: AttachmentNotice) => void; onMembers: (conversationId: string, memberIds: string[]) => void; onRevoked: (conversationId: string, reason: "removed" | "archived") => void; onStatus: (connected: boolean) => void };

export class PeerMesh {
  socket: Socket;
  peers = new Map<string, Peer>();
  iceServers: RTCIceServer[] = [];
  userId: string;
  callbacks: Callbacks;
  ready: Promise<void>;
  joined = new Map<string, string[]>();
  private offersInFlight = new Set<string>();

  constructor(userId: string, callbacks: Callbacks) {
    this.userId = userId;
    this.callbacks = callbacks;
    this.socket = io(import.meta.env.VITE_SOCKET_URL ?? API_URL, { auth: { token: getSessionToken() }, reconnection: true, reconnectionDelayMax: 10000 });
    this.socket.on("connect", () => callbacks.onStatus(true));
    this.socket.on("disconnect", () => callbacks.onStatus(false));
    this.socket.on("rtc:signal", (payload: { conversationId: string; fromUserId: string; signal: SignalingPayload }) => void this.onSignal(payload));
    this.socket.on("presence:update", (payload: { userId: string; online: boolean }) => callbacks.onPresence(payload.userId, payload.online));
    this.socket.on("message:fallback", callbacks.onSocketMessage);
    this.socket.on("attachment:new", callbacks.onAttachment);
    this.socket.on("conversation:members", (payload: { conversationId: string; memberIds: string[] }) => callbacks.onMembers(payload.conversationId, payload.memberIds));
    this.socket.on("conversation:revoked", (payload: { conversationId: string; reason: "removed" | "archived" }) => { this.leave(payload.conversationId); callbacks.onRevoked(payload.conversationId, payload.reason); });
    this.socket.on("connect", () => { for (const [conversationId, peerIds] of this.joined) void this.join(conversationId, peerIds); });
    this.ready = fetch(`${API_URL}/api/ice-config`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ""}` } }).then((res) => res.json()).then((data) => { this.iceServers = data.iceServers ?? []; }).catch(() => {});
  }

  private key(conversationId: string, userId: string) { return `${conversationId}:${userId}`; }
  async join(conversationId: string, peerIds: string[]) {
    const peers = [...new Set(peerIds)].filter((id) => id !== this.userId);
    this.joined.set(conversationId, peers);
    await this.ready;
    await new Promise<void>((resolve) => this.socket.emit("conversation:join", { conversationId }, () => resolve()));
    this.connectPeers(conversationId, peers);
  }

  connectPeers(conversationId: string, peerIds: string[]) {
    const peers = [...new Set(peerIds)].filter((id) => id !== this.userId);
    for (const peerId of peers) {
      const peer = this.makePeer(conversationId, peerId);
      const id = this.key(conversationId, peerId);
      if (this.userId.localeCompare(peerId) >= 0 || peer.pc.localDescription || this.offersInFlight.has(id)) continue;
      this.offersInFlight.add(id);
      void peer.pc.createOffer().then(async (offer) => {
        if (this.peers.get(id) !== peer || peer.pc.signalingState !== "stable") return;
        await peer.pc.setLocalDescription(offer);
        this.signal(conversationId, peerId, { kind: "offer", sdp: peer.pc.localDescription });
      }).catch((error) => console.warn("WebRTC offer failed", error)).finally(() => this.offersInFlight.delete(id));
    }
  }

  leave(conversationId: string) {
    this.joined.delete(conversationId);
    this.socket.emit("conversation:leave", { conversationId });
    for (const [key, peer] of this.peers) if (peer.conversationId === conversationId) { peer.pc.close(); this.peers.delete(key); this.offersInFlight.delete(key); }
  }

  reconcile(conversationId: string, peerIds: string[]) {
    const allowed = new Set(peerIds);
    for (const [key, peer] of this.peers) if (peer.conversationId === conversationId && !allowed.has(peer.userId)) { peer.pc.close(); this.peers.delete(key); }
    void this.join(conversationId, peerIds);
  }

  private makePeer(conversationId: string, userId: string): Peer {
    const id = this.key(conversationId, userId);
    const old = this.peers.get(id);
    if (old) return old;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { pc, conversationId, userId, pendingCandidates: [] };
    this.peers.set(id, peer);
    pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal(conversationId, userId, { kind: "candidate", candidate }); };
    pc.ondatachannel = ({ channel }) => this.bindChannel(peer, channel);
    pc.onconnectionstatechange = () => {
      console.info(JSON.stringify({ event: "rtc.connection_state", conversationId, peerId: userId, state: pc.connectionState }));
      if (["failed", "closed"].includes(pc.connectionState)) { pc.close(); this.peers.delete(id); }
    };
    if (this.userId.localeCompare(userId) < 0) this.bindChannel(peer, pc.createDataChannel("peerchat", { ordered: true }));
    return peer;
  }

  private bindChannel(peer: Peer, channel: RTCDataChannel) {
    peer.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const parsed = rtcEnvelopeSchema.safeParse(JSON.parse(event.data));
        if (parsed.success) this.callbacks.onEnvelope(peer.conversationId, peer.userId, parsed.data);
      } catch { /* Drop malformed peer data. */ }
    };
  }

  private signal(conversationId: string, toUserId: string, signal: SignalingPayload) { this.socket.emit("rtc:signal", { conversationId, toUserId, signal }); }

  private async onSignal(payload: { conversationId: string; fromUserId: string; signal: SignalingPayload }) {
    const peer = this.makePeer(payload.conversationId, payload.fromUserId);
    const { signal } = payload;
    try {
      if (signal.kind === "offer") {
        await peer.pc.setRemoteDescription(signal.sdp as RTCSessionDescriptionInit);
        await this.flushCandidates(peer);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        this.signal(payload.conversationId, payload.fromUserId, { kind: "answer", sdp: peer.pc.localDescription });
      } else if (signal.kind === "answer") {
        await peer.pc.setRemoteDescription(signal.sdp as RTCSessionDescriptionInit);
        await this.flushCandidates(peer);
      } else {
        const candidate = signal.candidate as RTCIceCandidateInit;
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(candidate);
        else peer.pendingCandidates.push(candidate);
      }
    } catch (error) { console.warn("WebRTC negotiation failed", error); }
  }

  private async flushCandidates(peer: Peer) {
    const pending = peer.pendingCandidates.splice(0);
    for (const candidate of pending) await peer.pc.addIceCandidate(candidate);
  }

  send(conversationId: string, targetIds: string[], envelope: RtcEnvelope) {
    const sent = new Set<string>();
    const data = JSON.stringify(envelope);
    for (const id of targetIds) {
      const channel = this.peers.get(this.key(conversationId, id))?.channel;
      if (channel?.readyState === "open" && channel.bufferedAmount < 512 * 1024) { channel.send(data); sent.add(id); }
    }
    return sent;
  }

  async sendFile(conversationId: string, targetIds: string[], file: File, progress: (sentBytes: number) => void) {
    const eligible = targetIds.filter((id) => this.peers.get(this.key(conversationId, id))?.channel?.readyState === "open");
    const failed = targetIds.filter((id) => !eligible.includes(id));
    if (eligible.length === 0) return { sentTo: [] as string[], failed };
    const transferId = crypto.randomUUID();
    const chunkBytes = 12 * 1024;
    const total = Math.ceil(file.size / chunkBytes);
    const start: RtcEnvelope = { type: "file-start", transferId, name: file.name, mimeType: file.type || "application/octet-stream", size: file.size, chunks: total };
    const channels = eligible.map((id) => this.peers.get(this.key(conversationId, id))!.channel!);
    channels.forEach((channel) => channel.send(JSON.stringify(start)));
    let sent = 0;
    for (let index = 0; index < total; index++) {
      const bytes = new Uint8Array(await file.slice(index * chunkBytes, (index + 1) * chunkBytes).arrayBuffer());
      const envelope: RtcEnvelope = { type: "file-chunk", transferId, index, data: encodeBytes(bytes) };
      const encoded = JSON.stringify(envelope);
      for (const channel of channels) {
        while (channel.bufferedAmount > 512 * 1024 && channel.readyState === "open") {
          channel.bufferedAmountLowThreshold = 256 * 1024;
          await new Promise<void>((resolve) => {
            const finish = () => { window.clearTimeout(timer); channel.removeEventListener("bufferedamountlow", finish); channel.removeEventListener("close", finish); resolve(); };
            const timer = window.setTimeout(finish, 15000);
            channel.addEventListener("bufferedamountlow", finish, { once: true });
            channel.addEventListener("close", finish, { once: true });
          });
          if (channel.readyState !== "open" || channel.bufferedAmount > 512 * 1024) return { sentTo: eligible, failed: targetIds };
        }
        if (channel.readyState !== "open") return { sentTo: eligible, failed: targetIds };
        channel.send(encoded);
      }
      sent += bytes.length;
      progress(sent);
    }
    const complete: RtcEnvelope = { type: "file-complete", transferId };
    channels.forEach((channel) => channel.send(JSON.stringify(complete)));
    return { sentTo: eligible, failed };
  }

  close() { this.peers.forEach(({ pc }) => pc.close()); this.peers.clear(); this.socket.disconnect(); }
}
