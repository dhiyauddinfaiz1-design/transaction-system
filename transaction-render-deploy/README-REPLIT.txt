Selamat Bank demo - Replit setup

1. Create a Node.js Repl.
2. Upload/extract the contents of this ZIP into the Repl root.
3. In Shell, run: npm install
4. Run: npm start
5. Open the Replit Webview.

The frontend files are in public/ because server.js serves that directory.
The app uses SQLite and creates bank.db on first start.
This is a demonstration app only, not a real banking/payment service.
For deployment, choose a hosting option with persistent storage for bank.db.
Do not use ephemeral/autoscaling storage if you need user/transaction data to persist.
Set NODE_ENV=production and configure a persistent DB_FILE path before public deployment.
