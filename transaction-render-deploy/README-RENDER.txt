# Transaction demo - Render deployment

This project is a Node.js + Express + SQLite demo application.

## Run locally
1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Run `npm start`.
4. Open http://localhost:3000

## Render settings
- Service type: Web Service
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Instance type: Free

Important: Render Free web services use an ephemeral filesystem. The SQLite database file (`bank.db`) can be lost when the service sleeps, restarts, or redeploys. Use only demo/test data unless the database is migrated to a persistent external database.

This is a demonstration banking interface, not a real financial service.
