# PeerChat walkthrough

The browser handles live delivery. Express stores text and file metadata in PostgreSQL. Socket.IO connects users to the right peers and carries text when WebRTC is unavailable. The React client uses TypeScript compiled to JavaScript by Vite.

## Opening a chat

1. Each authenticated Socket.IO connection joins a user room so it can receive updates while another chat is open.
2. Opening a conversation requests a second, conversation-specific room. The server checks membership and returns the people already viewing that chat. One tab per account participates in the mesh.
3. The newcomer offers an ordered WebRTC data channel to each existing viewer. This gives each pair one initiator. Socket.IO forwards offers, answers and ICE candidates only between viewers of that room.
4. Leaving, disconnecting, removal and archiving close peer connections. After a reconnect, the client rejoins the active conversation and refreshes stored history.

A full mesh of **n** participants uses **n(n − 1) / 2** links. Four people need six links, three per browser. A fifth would bring the total to ten. The limit bounds the cost while the topology remains quadratic. Invite redemption locks the group row in PostgreSQL before checking membership and claiming a spot, even when two separate invite codes are used.

## Sending a message

The sender creates a UUID, renders the text immediately and sends it to every open data channel. Each peer validates the active room and sender, accepts the message and replies with its ID. A receipt tells the sender that the receiving app accepted the message. It does not indicate that a person has read it.

- With no usable channels, the client immediately posts to Express. Otherwise it waits up to 500 ms for receipts from the channels it used.
- Express verifies membership, saves the text and sends the saved message through Socket.IO to unconfirmed members. A recipient with multiple sessions also gets a server copy so the other tabs stay current.
- A recipient merges live and historical copies by ID. A delayed receipt can cause two transports to carry the same text. The UI still shows one message.
- If the save fails, the sender can retry with the same ID. The API checks that a duplicate ID has the same sender, conversation and text before returning the existing record.
- Offline users can retrieve committed messages from history. Messages that reached a peer before a failed save may be visible only in that session. A closed tab, database outage or network failure can interrupt delivery.

## Sharing files

The size and type limits live in [the shared contracts](../packages/contracts/src/index.ts). One file at a time can be sent per browser. Each peer can receive a separate incoming stream.

1. If all recipients have an open channel, the sender announces a transfer ID, file name, size and MIME type.
2. The sender reads one slice of **12,288 bytes** at a time and sends the same binary frame to each peer. The final frame can be shorter. A 25 MiB file takes 2,134 frames. The sender pauses above 512 KiB queued per channel and resumes at 256 KiB.
3. The receiver checks each frame against the remaining length. It creates a Blob and acknowledges completion only for the declared size and transfer ID. Idle and malformed streams are discarded.
4. PostgreSQL stores the metadata. Direct bytes stay in browser memory. Reloading or signing out clears them. The app retains up to 100 MiB of recent completed direct downloads across chats and evicts the oldest first. In-flight transfers, download URLs and browser internals can use additional memory.
5. If someone is unavailable or a direct transfer fails, the client can upload to Cloudinary with a server signature. The server checks the asset before storing its reference. Downloads require membership and use a short-lived URL. Without storage credentials, the UI explains how to retry directly.

## Demo and measurement

Use separate browser profiles with different accounts. Search by name or email in **New conversation**, open the same chat in both browsers and wait for **Peer-to-peer**.

- Send a message. In local development, enable debug output in the sender’s browser console to see the elapsed time from sending to the last peer receipt. This uses one monotonic clock and excludes database persistence.
- Switch the second user to another conversation. Send again and watch the inactive chat preview update through Socket.IO. Reopen it and verify there is one copy. Disconnect the receiver completely, send a new message and check history after reconnecting.
- Send a file near the size limit. Download it before refreshing and compare its bytes with the original. Reload the receiving tab to see the session-only limit.
- Create a group and invite one new person per link. With four members viewing the group, each browser can connect to three peers. Try two separate invite links for the last spot to check the cap.

Two headless Chromium contexts on the same computer used loopback ICE candidates with no STUN or TURN service. Timing started at the sender’s data channel send and ended on its matching receipt. Each run sent 50 short text messages over an established connection. The test excluded setup, rendering and database writes.

| Local run | Peer receipts | Median | 95th percentile | Maximum |
| --- | ---: | ---: | ---: | ---: |
| First run | 50/50 | 7.5 ms | 13.2 ms | 16.4 ms |
| Final build | 50/50 | 7.35 ms | 12.3 ms | 17.8 ms |

Results on separate machines or networks can differ.

A separate run disabled WebRTC in one client to exercise Socket.IO. Other checks covered a deliberately dropped peer receipt, a lost HTTP response followed by a retry, a byte-for-byte 25 MiB download and a four-browser mesh. The database was an isolated PGlite instance using the existing Prisma migration. PGlite serializes database access, so a full PostgreSQL concurrency test on separate connections would give stronger evidence for the locking behavior.

These results support a local latency measurement and successful delivery in the tested cases. They establish no general latency bound or 100% delivery guarantee. Real restrictive NATs, production TURN relays and hosted Cloudinary uploads were outside the local run.

## Code map

| Area | Start here |
| --- | --- |
| Authentication and message persistence | [routes.ts](../apps/api/src/routes.ts) |
| Group permissions, invite locks and direct chats | [conversations.ts](../apps/api/src/conversations.ts) |
| Room admission and signaling | [socket.ts](../apps/api/src/socket.ts) |
| File storage and download checks | [attachments.ts](../apps/api/src/attachments.ts) |
| Offers, data channels and receipts | [mesh.ts](../apps/web/src/mesh.ts) |
| Binary frames and backpressure | [transfer.ts](../apps/web/src/transfer.ts) |
| React state, history and retries | [useChat.ts](../apps/web/src/ui/useChat.ts) |
