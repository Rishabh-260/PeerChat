import "dotenv/config";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import WebSocket, { createWebSocketStream } from "ws";

// Prisma 6's Neon adapter supports queries but cannot execute migration scripts.
// Let the native CLI manage migrations over a temporary loopback connection.
const env = { ...process.env };
let server;
if (env.NEON_WEBSOCKETS === "true") {
  const direct = new URL(env.DIRECT_URL);
  if (!direct.hostname.endsWith(".neon.tech")) throw new Error("Expected a Neon DIRECT_URL.");
  const endpoint = `wss://${direct.hostname}/v2`;
  server = createServer((socket) => {
    const ws = new WebSocket(endpoint, { handshakeTimeout: 15000 });
    const stream = createWebSocketStream(ws);
    stream.on("error", (error) => {
      console.error("Neon WebSocket failed:", error.message);
      socket.destroy();
    });
    socket.on("error", () => stream.destroy());
    socket.on("close", () => stream.destroy());
    stream.on("close", () => socket.destroy());
    socket.pipe(stream).pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  direct.hostname = "127.0.0.1";
  direct.port = String(server.address().port);
  // TLS is provided by WSS for the entire remote leg.
  direct.searchParams.set("sslmode", "disable");
  direct.searchParams.delete("channel_binding");
  env.DIRECT_URL = direct.href;
}

try {
  const require = createRequire(import.meta.url);
  const cli = join(dirname(require.resolve("prisma/package.json")), "build", "index.js");
  const child = spawn(process.execPath, [cli, "migrate", ...process.argv.slice(2)], {
    env, stdio: "inherit"
  });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  server?.close();
}
