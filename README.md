# PeerChat

PeerChat is a portfolio chat app that prefers direct browser-to-browser delivery for live messages and files. Express, Socket.IO, Neon Postgres, and Cloudinary provide identity, signaling, durable text history, and offline file fallback.

## Stack

- React, Vite, TypeScript
- Express REST API and Socket.IO signaling/fallback on Render
- WebRTC `RTCDataChannel` for peer data
- Neon PostgreSQL with Prisma
- Cloudinary authenticated raw assets for files that need offline retention
- Vercel for the web client

## Run locally

1. Install Node.js 20+ and PostgreSQL/Neon, then run `npm install` from this repository root.
2. Copy `.env.example` into `apps/api/.env` and `apps/web/.env`. Fill in `DATABASE_URL`, `DIRECT_URL`, and a random `JWT_SECRET`. Cloudinary and TURN values are optional for local development; without them, live P2P works on networks where ICE can establish a direct connection.
3. Generate Prisma and apply the initial schema: `npm run db:generate`, then `npm run db:migrate`.
4. Build shared types and launch both apps with `npm run dev`.
5. Open http://localhost:5173 and create accounts in two separate browser profiles to try a direct chat or a group.

The API listens on port 4000 and the Vite client on 5173. The client uses a short-lived bearer token for REST and Socket.IO authentication, so the frontend and backend can run on separate hosting domains.

## Configuration

The API needs `DATABASE_URL` (Neon pooled URL) and `DIRECT_URL` (Neon direct URL for migrations), `JWT_SECRET`, `CLIENT_ORIGIN`, and `PORT`. For Cloudinary fallback set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_UPLOAD_PRESET`, and optionally `CLOUDINARY_FOLDER`.

Set `STUN_URLS` and `TURN_URLS` as comma-separated ICE URLs. For production TURN, set `TURN_SHARED_SECRET` to the secret configured for a TURN REST API compatible service. The API issues one-hour, user-scoped credentials; do not expose the shared secret to the browser.

The browser uses `VITE_API_URL` and `VITE_SOCKET_URL`. Set both to the API origin. The token is stored in `sessionStorage` and sent in the `Authorization` header or Socket.IO auth payload. This supports separate Vercel and Render domains; protect the frontend against cross-site scripting because JavaScript can access session storage.

## Product behavior

- Direct chats and groups of up to four members are supported. The limit keeps the initial P2P mesh small.
- The sender renders a pending message and sends it over any open WebRTC data channel immediately while the same client-generated message ID is persisted through Express. If a peer channel is not open, Socket.IO fallback runs after persistence; offline members load it from message history.
- Files up to 25 MB are sent through WebRTC when all recipients are online and connected. Otherwise the client uses a signed Cloudinary upload. Peer-only files are session-only; Cloudinary files remain downloadable through a short-lived URL after a membership check.
- File MIME types are allowlisted in `apps/api/src/policy.ts`. This is a usability and basic risk filter, not malware scanning.
- WebRTC data channels use browser DTLS encryption. This app is not end-to-end encrypted for stored text: the API/database hold canonical message history.

## Deployment

1. Create a Neon project and use its pooled URL as `DATABASE_URL`, plus the direct URL as `DIRECT_URL`.
2. Configure a signed Cloudinary upload preset for authenticated raw assets with a 25 MB maximum, then set `CLOUDINARY_UPLOAD_PRESET`.
3. Configure a managed TURN REST API service. STUN-only mode is useful for development but cannot connect every NAT/firewall combination.
4. Deploy the API as a Render web service from the repo root. Build with `npm ci && npm run build`, start with `npm --workspace @peerchat/api run start`, and configure the required secrets. The blueprint runs `prisma migrate deploy` before a deployment.
5. Deploy the repository root as the Vercel project root; `vercel.json` builds the Vite workspace and publishes `apps/web/dist`. Set `VITE_API_URL` and `VITE_SOCKET_URL` to the Render API custom domain.
6. Set Render `CLIENT_ORIGIN` to the exact Vercel production origin (for example, `https://peerchat.vercel.app`). Set Vercel `VITE_API_URL` and `VITE_SOCKET_URL` to the Render API origin. No shared custom domain or `COOKIE_DOMAIN` is required.

See [the architecture note](docs/architecture.md) for event flow, boundaries, and known limitations.

## Quality checks

```sh
npm run typecheck
npm test
npm run build
```

The tests cover shared realtime validation, binary chunk encoding, upload limits, and direct conversation key behavior. Browser-level WebRTC tests require two browser clients and configured signaling/STUN/TURN infrastructure; run the manual acceptance flow in `docs/architecture.md` before publishing a demo.

## Resume material (edit with measured results)

- Built a TypeScript chat app combining WebRTC data channels with Socket.IO signaling and durable Postgres history, including reconnect and offline delivery paths.
- Designed authorization-aware group and file-sharing flows with short-lived Cloudinary download URLs and a four-member P2P mesh limit.
- Measured WebRTC connection success, TURN relay usage, and file-transfer completion across **[N]** test sessions; replace the bracketed value only after running the test.
