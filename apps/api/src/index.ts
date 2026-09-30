import { start } from "./server.js";

start().catch((error) => { console.error("Failed to start API", error); process.exit(1); });
