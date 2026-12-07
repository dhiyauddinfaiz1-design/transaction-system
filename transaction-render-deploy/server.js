'use strict';
const express = require('express'), helmet = require('helmet'), rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3'), crypto = require('crypto'), path = require('path');
const scrypt = require('util').promisify(crypto.scrypt);

const PROD = process.env.NODE_ENV === 'production';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').toLowerCase();
const START = Number(process.env.START_BALANCE_CENTS || 100000); // demo: RM 1,000 for new users
const LIMIT = 1000000, SESSION = 30 * 60;                        // RM 10,000/day, 30 min idle
const BANKS = ['Maybank', 'CIMB Bank', 'Public Bank', 'RHB Bank', 'Bank Islam', 'Bank Rakyat', 'AmBank', 'Hong Leong Bank'];
const BILLERS = ['Tenaga Nasional (TNB)', 'Air Selangor', 'Unifi / TM', 'Maxis', 'CelcomDigi', 'Astro', 'Indah Water'];

// ---------- database ----------
const db = new Database(process.env.DB_FILE || 'bank.db');
db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  pass_hash TEXT NOT NULL, pin_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user',
  balance_cents INTEGER NOT NULL DEFAULT 0 CHECK(balance_cents >= 0), pin_fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT(datetime('now')));
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tx(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), direction TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, amount_cents INTEGER NOT NULL, fee_cents INTEGER NOT NULL DEFAULT 0, ref TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT(datetime('now')));
CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY, name TEXT NOT NULL, currency TEXT NOT NULL, zone INTEGER NOT NULL DEFAULT 0, icon TEXT, color TEXT);
CREATE TABLE IF NOT EXISTS packs(id INTEGER PRIMARY KEY, game_id TEXT NOT NULL REFERENCES games(id), qty INTEGER NOT NULL, price_cents INTEGER NOT NULL CHECK(price_cents > 0));
CREATE TABLE IF NOT EXISTS promos(code TEXT PRIMARY KEY, pct INTEGER NOT NULL CHECK(pct BETWEEN 1 AND 50), max_uses INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS favs(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL,
  player_id TEXT NOT NULL, zone TEXT NOT NULL DEFAULT '', UNIQUE(user_id, game_id, player_id, zone));
`);
if (!db.prepare('SELECT 1 FROM games').get()) {
  const G = [
    ['ml', 'Mobile Legends', 'Diamonds', 1, '⚔️', '#6a3df0', [[86, 690], [172, 1350], [257, 2000], [706, 5400], [2195, 16000]]],
    ['pubg', 'PUBG Mobile', 'UC', 0, '🎯', '#9a6a10', [[60, 450], [325, 2200], [660, 4400], [1800, 11000]]],
    ['ff', 'Free Fire', 'Diamonds', 0, '🔥', '#c2410c', [[70, 490], [140, 950], [355, 2300], [720, 4600]]],
    ['gi', 'Genshin Impact', 'Genesis Crystals', 0, '✨', '#1f6fa8', [[60, 490], [300, 2300], [980, 7500], [1980, 15000]]],
    ['val', 'Valorant', 'VP', 0, '🛡️', '#b4232f', [[475, 1900], [1000, 3800], [2050, 7600]]]];
  const ig = db.prepare('INSERT INTO games VALUES(?,?,?,?,?,?)'), ip = db.prepare('INSERT INTO packs(game_id,qty,price_cents) VALUES(?,?,?)');
  db.transaction(() => { for (const g of G) { ig.run(...g.slice(0, 6)); for (const p of g[6]) ip.run(g[0], ...p); } })();
  db.prepare("INSERT INTO promos(code,pct,max_uses) VALUES('SELAMAT10',10,100),('RAYA5',5,100)").run();
}
setInterval(() => db.prepare('DELETE FROM sessions WHERE expires<?').run(Math.floor(Date.now() / 1000)), 600000).unref();

// ---------- helpers ----------
const E = (c, m) => Object.assign(new Error(m), { c });
const h = f => (q, s, n) => Promise.resolve(f(q, s)).catch(n);
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const hashSecret = async v => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await scrypt(v, s, 64)).toString('hex'); };
const verify = async (v, st) => { const [s, k] = st.split(':'); return crypto.timingSafeEqual(await scrypt(v, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); };
const cents = v => /^\d{1,6}(\.\d{1,2})?$/.test(String(v)) && Number(v) > 0 ? Math.round(Number(v) * 100) : null;
const pub = u => ({ name: u.name, email: u.email, phone: u.phone, role: u.role, balance: u.balance_cents });
let DUMMY;

function startSession(s, uid) {
  const t = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(t), uid, now() + SESSION);
  s.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION}${PROD ? '; Secure' : ''}`);
}
function auth(q, s, n) {
  const c = (q.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('sid='));
  const th = c && sha(c.slice(4));
  const u = th && db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?').get(th, now());
  if (!u) return s.status(401).json({ error: 'Session expired. Please log in again.' });
  db.prepare('UPDATE sessions SET expires=? WHERE token_hash=?').run(now() + SESSION, th);
  q.user = u; q.th = th; n();
}
const adm = (q, s, n) => q.user.role === 'admin' ? n() : s.status(403).json({ error: 'Admin only.' });

async function checkPin(u, pin) {
  const t = Date.now(), p = String(pin || '');
  if (u.locked_until > t) throw E(423, `Transactions are locked. Try again in ${Math.ceil((u.locked_until - t) / 60000)} min.`);
  if (!/^\d{6}$/.test(p) || !(await verify(p, u.pin_hash))) {
    const f = u.pin_fails + 1;
    if (f >= 5) { db.prepare('UPDATE users SET pin_fails=0, locked_until=? WHERE id=?').run(t + 900000, u.id); throw E(423, 'Too many wrong PINs. Transactions are locked for 15 minutes.'); }
    db.prepare('UPDATE users SET pin_fails=? WHERE id=?').run(f, u.id);
    throw E(403, `Incorrect PIN. ${5 - f} attempt(s) left.`);
  }
  if (u.pin_fails) db.prepare('UPDATE users SET pin_fails=0 WHERE id=?').run(u.id);
}

// Atomic debit: balance check, daily limit, ledger row. Throws -> everything rolls back.
const spend = db.transaction((uid, amt, fee, kind, title) => {
  const b = db.prepare('SELECT balance_cents b FROM users WHERE id=?').get(uid).b;
  const used = db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM tx WHERE user_id=? AND direction='out' AND date(created_at)=date('now')").get(uid).s;
  if (b < amt + fee) throw E(400, 'Insufficient balance.');
  if (used + amt > LIMIT) throw E(400, 'This exceeds your daily limit of RM 10,000.');
  db.prepare('UPDATE users SET balance_cents=balance_cents-? WHERE id=?').run(amt + fee, uid);
  const ref = 'SB' + Date.now().toString().slice(-8) + crypto.randomInt(100, 999);
  db.prepare("INSERT INTO tx(user_id,direction,kind,title,amount_cents,fee_cents,ref) VALUES(?,?,?,?,?,?,?)").run(uid, 'out', kind, title, amt, fee, ref);
  return ref;
});

// ---------- app ----------
const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
const D = helmet.contentSecurityPolicy.getDefaultDirectives();
app.use(helmet({ contentSecurityPolicy: { directives: { ...D, 'upgrade-insecure-requests': PROD ? [] : null } } }));
app.use(express.json({ limit: '10kb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60000, limit: 300, standardHeaders: true, legacyHeaders: false }));
const strict = rateLimit({ windowMs: 15 * 60000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes.' } });
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/register', strict, h(async (q, s) => {
  const b = q.body || {}, name = String(b.name || '').trim(), email = String(b.email || '').trim().toLowerCase(), phone = String(b.phone || '').trim();
  if (name.length < 2 || name.length > 60) throw E(400, 'Enter your full name (2–60 characters).');
  if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw E(400, 'Enter a valid email address.');
  if (!/^01\d{8,9}$/.test(phone)) throw E(400, 'Enter a Malaysian mobile number, e.g. 0123456789.');
  if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 72) throw E(400, 'Password must be 8–72 characters.');
  if (!/^\d{6}$/.test(String(b.pin || ''))) throw E(400, 'Transaction PIN must be exactly 6 digits.');
  const ph = await hashSecret(b.password), pn = await hashSecret(String(b.pin));
  let id;
  try {
    id = db.prepare('INSERT INTO users(email,phone,name,pass_hash,pin_hash,role,balance_cents) VALUES(?,?,?,?,?,?,?)')
      .run(email, phone, name, ph, pn, email === ADMIN_EMAIL ? 'admin' : 'user', START).lastInsertRowid;
  } catch { throw E(409, 'An account with this email or mobile number already exists.'); }
  startSession(s, id);
  s.status(201).json({ user: pub(db.prepare('SELECT * FROM users WHERE id=?').get(id)) });
}));

app.post('/api/login', strict, h(async (q, s) => {
  const email = String((q.body || {}).email || '').trim().toLowerCase(), pw = String((q.body || {}).password || '');
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  DUMMY = DUMMY || await hashSecret('dummy');
  const ok = await verify(pw, u ? u.pass_hash : DUMMY);
  if (!u || !ok) throw E(401, 'Incorrect email or password.');
  startSession(s, u.id); s.json({ user: pub(u) });
}));

app.post('/api/logout', auth, (q, s) => {
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(q.th);
  s.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); s.json({ ok: true });
});
app.get('/api/me', auth, (q, s) => s.json({ user: pub(q.user) }));
app.get('/api/history', auth, (q, s) => s.json(db.prepare('SELECT * FROM tx WHERE user_id=? ORDER BY id DESC LIMIT 100').all(q.user.id)));

app.post('/api/transfer', auth, h(async (q, s) => {
  const { type, to, bank, amount, note, pin } = q.body || {};
  await checkPin(q.user, pin);
  const a = cents(amount);
  if (!a) throw E(400, 'Enter a valid amount.');
  if (!/^\d{8,16}$/.test(String(to || ''))) throw E(400, type === 'duitnow' ? 'Enter a valid mobile number.' : 'Enter a valid account number (8–16 digits).');
  if (type !== 'duitnow' && !(type === 'interbank' && BANKS.includes(bank))) throw E(400, 'Choose a valid transfer type and bank.');
  const fee = type === 'interbank' ? 50 : 0;
  const rcv = type === 'duitnow' ? db.prepare('SELECT id FROM users WHERE phone=?').get(String(to)) : null;
  if (rcv && rcv.id === q.user.id) throw E(400, 'You cannot transfer to yourself.');
  const label = (type === 'duitnow' ? 'DuitNow ' : bank + ' ') + to + (note ? ' – ' + String(note).slice(0, 30) : '');
  const ref = db.transaction(() => {
    const r = spend(q.user.id, a, fee, 'transfer', 'Transfer to ' + label);
    if (rcv) {
      db.prepare('UPDATE users SET balance_cents=balance_cents+? WHERE id=?').run(a, rcv.id);
      db.prepare("INSERT INTO tx(user_id,direction,kind,title,amount_cents,ref) VALUES(?,?,?,?,?,?)").run(rcv.id, 'in', 'transfer', 'Received from ' + q.user.name, a, r);
    }
    return r;
  })();
  s.json({ ref, paid: a, fee, title: 'Transfer to ' + label });
}));

app.post('/api/bill', auth, h(async (q, s) => {
  const { biller, account, amount, pin } = q.body || {};
  await checkPin(q.user, pin);
  const a = cents(amount);
  if (!BILLERS.includes(biller)) throw E(400, 'Choose a biller.');
  if (!/^\d{6,16}$/.test(String(account || ''))) throw E(400, 'Enter a bill account number (6–16 digits).');
  if (!a) throw E(400, 'Enter a valid amount.');
  const title = `Bill – ${biller} (${account})`;
  s.json({ ref: spend(q.user.id, a, 0, 'bill', title), paid: a, fee: 0, title });
}));

app.get('/api/games', auth, (q, s) => {
  const g = db.prepare('SELECT * FROM games').all(), p = db.prepare('SELECT id,game_id,qty,price_cents FROM packs ORDER BY game_id,qty').all();
  s.json(g.map(x => ({ ...x, packs: p.filter(y => y.game_id === x.id) })));
});
app.post('/api/topup', auth, h(async (q, s) => {
  const { packId, playerId, zoneId, promo, pin, save } = q.body || {};
  await checkPin(q.user, pin);
  const p = db.prepare('SELECT p.qty,p.price_cents,g.id gid,g.name,g.currency,g.zone FROM packs p JOIN games g ON g.id=p.game_id WHERE p.id=?').get(Number(packId));
  if (!p) throw E(404, 'Choose an amount to buy.');
  const pid = String(playerId || ''), zid = p.zone ? String(zoneId || '') : '';
  if (!/^\d{5,12}$/.test(pid)) throw E(400, 'Enter a valid Player ID (5–12 digits).');
  if (p.zone && !/^\d{3,5}$/.test(zid)) throw E(400, 'Enter a valid Zone ID (3–5 digits).');
  const title = `Top up – ${p.name} ${p.qty.toLocaleString('en-US')} ${p.currency} (ID ${pid}${zid ? ' ' + zid : ''})`;
  let price = p.price_cents;
  const ref = db.transaction(() => {
    if (promo) {
      const c = db.prepare('SELECT * FROM promos WHERE code=? AND used<max_uses').get(String(promo).trim().toUpperCase());
      if (!c) throw E(400, 'This promo code is invalid or fully used.');
      price = Math.round(price * (100 - c.pct) / 100);
      db.prepare('UPDATE promos SET used=used+1 WHERE code=?').run(c.code);
    }
    const r = spend(q.user.id, price, 0, 'topup', title);
    if (save && db.prepare('SELECT COUNT(*) n FROM favs WHERE user_id=? AND game_id=?').get(q.user.id, p.gid).n < 5)
      db.prepare('INSERT OR IGNORE INTO favs(user_id,game_id,player_id,zone) VALUES(?,?,?,?)').run(q.user.id, p.gid, pid, zid);
    return r;
  })();
  s.json({ ref, paid: price, fee: 0, title });
}));

app.get('/api/favs', auth, (q, s) => s.json(db.prepare('SELECT id,game_id,player_id,zone FROM favs WHERE user_id=?').all(q.user.id)));
app.delete('/api/favs/:id', auth, (q, s) => { db.prepare('DELETE FROM favs WHERE id=? AND user_id=?').run(Number(q.params.id), q.user.id); s.json({ ok: true }); });

// ---------- admin ----------
app.put('/api/admin/packs/:id', auth, adm, (q, s) => {
  const c = cents((q.body || {}).price);
  if (!c || c > 500000) throw E(400, 'Price must be between RM 0.01 and RM 5,000.');
  if (!db.prepare('UPDATE packs SET price_cents=? WHERE id=?').run(c, Number(q.params.id)).changes) throw E(404, 'Pack not found.');
  s.json({ ok: true });
});
app.get('/api/admin/promos', auth, adm, (q, s) => s.json(db.prepare('SELECT * FROM promos').all()));
app.post('/api/admin/promos', auth, adm, (q, s) => {
  const c = String((q.body || {}).code || '').toUpperCase(), p = Number(q.body.pct), m = Number(q.body.max);
  if (!/^[A-Z0-9]{4,16}$/.test(c)) throw E(400, 'Code must be 4–16 letters or numbers.');
  if (!Number.isInteger(p) || p < 1 || p > 50) throw E(400, 'Discount must be 1–50%.');
  if (!Number.isInteger(m) || m < 1) throw E(400, 'Max uses must be at least 1.');
  try { db.prepare('INSERT INTO promos(code,pct,max_uses) VALUES(?,?,?)').run(c, p, m); } catch { throw E(409, 'That code already exists.'); }
  s.status(201).json({ ok: true });
});
app.delete('/api/admin/promos/:code', auth, adm, (q, s) => { db.prepare('DELETE FROM promos WHERE code=?').run(q.params.code); s.json({ ok: true }); });

app.use('/api', (q, s) => s.status(404).json({ error: 'Not found.' }));
app.use((e, q, s, n) => {
  const c = e.c || e.status;
  if (!e.c && !(c && c < 500)) console.error(e);
  s.status(c && c < 500 ? c : 500).json({ error: e.c ? e.message : c && c < 500 ? 'Bad request.' : 'Server error. Try again.' });
});
app.listen(process.env.PORT || 3000, () => console.log('Selamat Bank running on http://localhost:' + (process.env.PORT || 3000)));
