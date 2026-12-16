# PeerChat

PeerChat connects browsers over WebRTC for live text and file sharing in conversations of up to four people. Express saves text in PostgreSQL, Socket.IO handles signaling and message fallback, and optional Cloudinary storage keeps files available when peers are offline.

![Group chat with four connected peers and a shared file](docs/group-chat.png)

[Sign-in screen](docs/sign-in.webp) · [Mobile chat](docs/mobile-chat.png) · [Architecture and demo](docs/architecture.md)

## Stack

- React, Vite, TypeScript
- Express REST API and Socket.IO signaling/fallback on Render
- WebRTC `RTCDataChannel` for peer data
- Neon PostgreSQL with Prisma
- Cloudinary authenticated raw assets for files that need offline retention
- Vercel for the web client

## Run locally

1. Install Node.js 20+ and PostgreSQL/Neon, then run `npm install` from this repository root.
2. Copy the API section of `.env.example` to `apps/api/.env` and the two `VITE_` entries to `apps/web/.env`. Fill in `DATABASE_URL`, `DIRECT_URL`, and a random `JWT_SECRET` on the server. Cloudinary and TURN are optional for local development. Direct channels work where ICE can establish a connection.
3. Run `npm run db:generate` and then `npm run db:deploy -w apps/api` to generate the Prisma client and apply the checked-in migrations.
4. Build shared types and launch both apps with `npm run dev`.
5. Open http://localhost:5173 and create accounts in two separate browser profiles to try a direct chat or a group.

The API listens on port 4000 and the Vite client on 5173. The client uses a seven-day bearer token for REST and Socket.IO authentication, so the frontend and backend can run on separate hosting domains.

## Configuration

The API needs `DATABASE_URL` (Neon pooled URL) and `DIRECT_URL` (Neon direct URL for migrations), `JWT_SECRET`, `CLIENT_ORIGIN`, and `PORT`. For Cloudinary fallback set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_UPLOAD_PRESET`, and optionally `CLOUDINARY_FOLDER`.

If PostgreSQL connections on port 5432 time out, set `NEON_WEBSOCKETS=true` in `apps/api/.env` for Neon. Keep both Neon connection strings unchanged. The API will use secure WebSockets on port 443. The npm migration scripts connect Prisma to Neon through a temporary loopback relay over the same transport. Run `npm run db:status -w apps/api` to verify migration status. Leave this setting off for local PostgreSQL or standard TCP connections.

Set `STUN_URLS` and `TURN_URLS` as comma-separated ICE URLs. For production TURN, set `TURN_SHARED_SECRET` to the secret configured for a TURN REST API compatible service. The API issues one-hour, user-scoped credentials; do not expose the shared secret to the browser.

The browser uses `VITE_API_URL` and `VITE_SOCKET_URL`. Set both to the API origin. The token is stored in `sessionStorage` and sent in the `Authorization` header or Socket.IO auth payload. This supports separate Vercel and Render domains; protect the frontend against cross-site scripting because JavaScript can access session storage.

## Product behavior

- Direct chats and groups of up to four members are supported. The limit keeps the initial P2P mesh small.
- Open chats use WebRTC for live text. The client collects peer receipts for up to 500 ms and posts the message to Express. The server saves it and uses Socket.IO for recipients without a receipt. Offline members can load saved history. A failed save can be retried with the original ID.
- Files up to 25 MB travel in 12 KB binary WebRTC frames when all recipients are connected. Otherwise the client uses a signed Cloudinary upload. Direct files are temporary. Cloudinary files remain downloadable through a short-lived URL after a membership check.
- Both sides use the file limits and MIME type allowlist in `packages/contracts/src/index.ts`. This filter does not scan file contents.
- WebRTC data channels use browser DTLS encryption. This app is not end-to-end encrypted for stored text: the API/database hold canonical message history.

## Deployment

1. Create a Neon project and use its pooled URL as `DATABASE_URL`, plus the direct URL as `DIRECT_URL`.
2. Configure a signed Cloudinary upload preset for authenticated raw assets with a 25 MB maximum, then set `CLOUDINARY_UPLOAD_PRESET`.
3. Configure a managed TURN REST API service. STUN-only mode is useful for development but cannot connect every NAT/firewall combination.
4. Deploy the API as a Render web service from the repo root. Build with `npm ci && npm run build`, start with `npm --workspace @peerchat/api run start`, and configure the required secrets. The blueprint runs `prisma migrate deploy` before a deployment.
5. Deploy the repository root as the Vercel project root; `vercel.json` builds the Vite workspace and publishes `apps/web/dist`. Set `VITE_API_URL` and `VITE_SOCKET_URL` to the Render API custom domain.
6. Set Render `CLIENT_ORIGIN` to the exact Vercel production origin (for example, `https://peerchat.vercel.app`). Set Vercel `VITE_API_URL` and `VITE_SOCKET_URL` to the Render API origin. No shared custom domain or `COOKIE_DOMAIN` is required.

Deploy the API and frontend together. This version changes signaling and the file protocol. Refresh open tabs after deployment. No database schema changes are needed for existing installations.

See [the architecture walkthrough](docs/architecture.md) for event flow, demo steps, local measurements and limitations. The [artwork note](docs/artwork.md) records the sign-in illustration source.

## Quality checks

```sh
npm run typecheck
npm test
npm run build
```

The tests cover routing, group capacity, binary file transfer, shared validation and timeline deduplication. For live WebRTC, follow the [browser demo](docs/architecture.md#demo-and-measurement) with two or more accounts.
