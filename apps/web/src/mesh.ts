import {
  rtcEnvelopeSchema,
  type Attachment,
  type ChatMessage,
  type ClientToServerEvents,
  type RtcEnvelope,
  type ServerToClientEvents,
  type Signal,
  type SignalingPayload
} from "@peerchat/contracts";
import { io, type Socket } from "socket.io-client";
import { API_URL, api, getSessionToken } from "./api";
import { BUFFER_LIMIT, IncomingFile, streamFile } from "./transfer";

type Callbacks = {
  onStatus: (connected: boolean) => void;
  onPeers: (connected: string[]) => void;
  onMessage: (message: ChatMessage, via: "P2P" | "SOCKET") => void;
  onFile: (file: Attachment, data?: Blob) => void;
  onUpdate: () => void;
  onRevoked: ServerToClientEvents["conversation:revoked"];
};

type Peer = {
  pc: RTCPeerConnection;
  candidates: RTCIceCandidateInit[];
  channel?: RTCDataChannel;
  file?: IncomingFile;
  timeout?: number;
};

function send(channel: RTCDataChannel | undefined, envelope: RtcEnvelope) {
  if (channel?.readyState !== "open" || channel.bufferedAmount > BUFFER_LIMIT) return false;
  try {
    channel.send(JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export class PeerMesh {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  private peers = new Map<string, Peer>();
  private active?: string;
  private iceServers: RTCIceServer[] = [];
  private ready: Promise<void>;
  private receipts = new Map<string, (peer: string) => void>();

  constructor(private events: Callbacks) {
    this.ready = api<{ iceServers: RTCIceServer[] }>("/ice-config", { signal: AbortSignal.timeout(5000) })
      .then((data) => {
        this.iceServers = data.iceServers;
      })
      .catch(() => {});
    this.socket = io(import.meta.env.VITE_SOCKET_URL ?? API_URL, {
      auth: { token: getSessionToken() },
      reconnectionDelayMax: 10000
    });
    this.socket.on("connect", () => {
      events.onStatus(true);
      if (this.active) void this.join(this.active);
    });
    this.socket.on("disconnect", () => {
      this.reset();
      events.onStatus(false);
    });
    this.socket.on("conversation:updated", events.onUpdate);
    this.socket.on("conversation:revoked", (payload) => {
      if (this.active === payload.conversationId) this.leave();
      events.onRevoked(payload);
    });
    this.socket.on("message:fallback", (message) => events.onMessage(message, "SOCKET"));
    this.socket.on("attachment:new", (file) => events.onFile(file));
    this.socket.on("peer:left", ({ conversationId, userId }) => {
      if (conversationId === this.active) this.drop(userId);
    });
    this.socket.on("rtc:signal", (payload) => void this.receiveSignal(payload));
  }

  // The newest viewer offers to everyone already present. No pair offers twice.
  async join(id: string) {
    this.active = id;
    if (!this.socket.connected) return;
    const socketId = this.socket.id;
    await this.ready;
    if (this.active !== id || this.socket.id !== socketId || !window.RTCPeerConnection) return;
    this.socket.emit("conversation:join", { conversationId: id }, ({ ok, peers }) => {
      if (ok && this.active === id) for (const userId of peers) void this.offer(id, userId);
    });
  }

  private report() {
    this.events.onPeers(
      [...this.peers].filter(([, peer]) => peer.channel?.readyState === "open").map(([id]) => id)
    );
  }
  private drop(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    window.clearTimeout(peer.timeout);
    peer.file = undefined;
    peer.pc.close();
    this.report();
  }
  private reset() {
    for (const id of this.peers.keys()) this.drop(id);
  }
  leave() {
    if (this.active && this.socket.connected)
      this.socket.emit("conversation:leave", { conversationId: this.active });
    this.active = undefined;
    this.reset();
  }
  close() {
    this.leave();
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }

  private signal(conversationId: string, toUserId: string, signal: SignalingPayload) {
    if (this.active === conversationId && this.socket.connected)
      this.socket.emit("rtc:signal", { conversationId, toUserId, signal });
  }
  private peer(room: string, id: string): Peer {
    const existing = this.peers.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { pc, candidates: [] };
    this.peers.set(id, peer);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && this.peers.get(id) === peer) this.signal(room, id, { kind: "candidate", candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" && this.peers.get(id) === peer) this.drop(id);
    };
    pc.ondatachannel = ({ channel }) => this.bind(room, id, peer, channel);
    return peer;
  }
  private async offer(room: string, id: string) {
    try {
      const peer = this.peer(room, id);
      this.bind(room, id, peer, peer.pc.createDataChannel("peerchat", { ordered: true }));
      await peer.pc.setLocalDescription();
      this.signal(room, id, { kind: "offer", sdp: peer.pc.localDescription!.sdp });
    } catch {
      this.drop(id);
    }
  }
  private async receiveSignal({ conversationId: room, fromUserId: id, signal }: Signal) {
    if (room !== this.active) return;
    try {
      const { pc, candidates } = this.peer(room, id);
      if (signal.kind === "candidate") {
        const candidate = signal.candidate;
        if (pc.remoteDescription) await pc.addIceCandidate(candidate);
        else candidates.push(candidate);
        return;
      }
      await pc.setRemoteDescription({ type: signal.kind, sdp: signal.sdp });
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate);
      if (signal.kind === "offer") {
        await pc.setLocalDescription();
        this.signal(room, id, { kind: "answer", sdp: pc.localDescription!.sdp });
      }
    } catch {
      if (this.active === room && signal.kind !== "candidate") this.drop(id);
    }
  }

  private expireIdleFile(peer: Peer) {
    window.clearTimeout(peer.timeout);
    peer.timeout = window.setTimeout(() => {
      peer.file = undefined;
    }, 120000);
  }
  private bind(room: string, id: string, peer: Peer, channel: RTCDataChannel) {
    peer.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.onopen = () => this.report();
    channel.onclose = () => {
      if (this.peers.get(id) === peer) this.drop(id);
    };
    channel.onmessage = ({ data }) => {
      if (this.peers.get(id) !== peer || room !== this.active) return;
      if (data instanceof ArrayBuffer) {
        if (!peer.file?.append(data)) peer.file = undefined;
        else this.expireIdleFile(peer);
        return;
      }
      let envelope: RtcEnvelope;
      try {
        envelope = rtcEnvelopeSchema.parse(JSON.parse(data));
      } catch {
        return;
      }
      switch (envelope.type) {
        case "received":
          this.receipts.get(envelope.id)?.(id);
          break;
        case "chat":
          if (envelope.message.senderId !== id || envelope.message.conversationId !== room) return;
          this.events.onMessage(envelope.message, "P2P");
          send(channel, { type: "received", id: envelope.message.id });
          break;
        case "file-start":
          peer.file = new IncomingFile(envelope);
          this.expireIdleFile(peer);
          break;
        case "file-complete": {
          window.clearTimeout(peer.timeout);
          const file = peer.file;
          peer.file = undefined;
          const blob = file?.finish(envelope.transferId);
          if (!file || !blob) return;
          const { name, mimeType, size, transferId } = file.meta;
          this.events.onFile(
            {
              id: transferId,
              conversationId: room,
              uploaderId: id,
              name,
              mimeType,
              size,
              storage: "PEER",
              createdAt: new Date().toISOString()
            },
            blob
          );
          send(channel, { type: "received", id: transferId });
          break;
        }
      }
    };
  }

  private waitForReceipts(id: string, targets: string[], timeout: number) {
    if (!targets.length) return Promise.resolve<string[]>([]);
    return new Promise<string[]>((resolve) => {
      const received = new Set<string>();
      const finish = () => {
        clearTimeout(timer);
        this.receipts.delete(id);
        resolve([...received]);
      };
      const timer = setTimeout(finish, timeout);
      this.receipts.set(id, (peer) => {
        if (targets.includes(peer)) received.add(peer);
        if (received.size === targets.length) finish();
      });
    });
  }

  sendMessage(message: ChatMessage, targets: string[]) {
    if (this.active !== message.conversationId) return Promise.resolve<string[]>([]);
    const start = performance.now();
    const sent = targets.filter((id) => send(this.peers.get(id)?.channel, { type: "chat", message }));
    return this.waitForReceipts(message.id, sent, 500).then((confirmed) => {
      if (import.meta.env.DEV && confirmed.length > 0 && confirmed.length === targets.length)
        console.debug("PeerChat WebRTC receipt round trip (ms)", (performance.now() - start).toFixed(1));
      return confirmed;
    });
  }

  async sendFile(
    room: string,
    targets: string[],
    file: File,
    transferId: string,
    progress: (bytes: number) => void
  ) {
    if (this.active !== room || !targets.length) return false;
    const channels: RTCDataChannel[] = [];
    for (const id of targets) {
      const channel = this.peers.get(id)?.channel;
      if (channel?.readyState !== "open") return false;
      channels.push(channel);
    }
    try {
      const start = { type: "file-start", transferId, name: file.name, mimeType: file.type, size: file.size };
      for (const channel of channels) channel.send(JSON.stringify(start));
      await streamFile(file, channels, progress);
      for (const channel of channels) channel.send(JSON.stringify({ type: "file-complete", transferId }));
      const received = await this.waitForReceipts(transferId, targets, 15000);
      return received.length === targets.length;
    } catch {
      return false;
    }
  }
}
