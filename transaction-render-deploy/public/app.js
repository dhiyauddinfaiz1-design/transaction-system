'use strict';
const BANKS = ['Maybank', 'CIMB Bank', 'Public Bank', 'RHB Bank', 'Bank Islam', 'Bank Rakyat', 'AmBank', 'Hong Leong Bank'];
const BILLERS = ['Tenaga Nasional (TNB)', 'Air Selangor', 'Unifi / TM', 'Maxis', 'CelcomDigi', 'Astro', 'Indah Water'];
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rm = c => 'RM ' + (c / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dt = t => new Date(t.replace(' ', 'T') + 'Z').toLocaleString('en-MY', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
let me = null, view = 'home', gm = null, idle;

async function api(p, m = 'GET', b) {
  const r = await fetch('/api' + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && me) { me = null; login(); }
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.');
  return d;
}
function shell(body) {
  const t = [['home', '⌂', 'Home'], ['transfer', '⇄', 'Transfer'], ['bills', '▤', 'Bills'], ['topup', '🎮', 'Top up'], ['history', '≡', 'History']];
  if (me.role === 'admin') t.push(['admin', '⚙', 'Admin']);
  $('#app').innerHTML = `<header class="top"><div class="logo"><i></i>Selamat Bank</div><button class="q sm" id="out">Log out</button></header><main id="main">${body || ''}</main>
  <nav><div style="grid-template-columns:repeat(${t.length},1fr)">${t.map(x => `<button data-v="${x[0]}" class="${view === x[0] ? 'on' : ''}"><b>${x[1]}</b>${x[2]}</button>`).join('')}</div></nav>`;
  $('#out').onclick = async () => { await api('/logout', 'POST').catch(() => {}); me = null; login(); };
  $$('nav button').forEach(b => b.onclick = () => { view = b.dataset.v; gm = null; render(); });
}
// Renders a card with fields (anything with a name attribute), an error line and a submit button.
function form(html, label, fn) {
  $('#main').innerHTML = `<div class="card">${html}<div class="err" id="err" role="alert"></div><button class="btn" id="sub">${label}</button></div>`;
  $('#sub').onclick = async () => {
    const o = {}, btn = $('#sub');
    $$('#main [name]').forEach(i => o[i.name] = i.type === 'checkbox' ? i.checked : i.value.trim());
    $('#err').textContent = ''; btn.disabled = true;
    try { await fn(o); } catch (e) { $('#err').textContent = e.message; btn.disabled = false; }
  };
}
const pinField = () => `<label for="pin">Transaction PIN</label><input id="pin" name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" class="pin">`;
const rows = l => l.length ? l.map(x => `<div class="row"><div>${esc(x.title)}<small>${dt(x.created_at)} · ${x.ref}</small></div><div class="${x.direction}">${x.direction === 'in' ? '+' : '−'}${rm(x.amount_cents + x.fee_cents)}</div></div>`).join('') : '<p class="note">No transactions yet.</p>';

async function done(r) {
  me = (await api('/me')).user; view = 'receipt';
  shell(`<div class="card rc"><div class="tick">✓</div><h3>Payment successful</h3><div class="big">${rm(r.paid)}</div>
  <div style="margin-top:12px"><div class="row"><span>Details</span><b style="text-align:right">${esc(r.title)}</b></div>
  <div class="row"><span>Fee</span><b>${rm(r.fee)}</b></div><div class="row"><span>Reference no.</span><b>${r.ref}</b></div>
  <div class="row"><span>Balance now</span><b>${rm(me.balance)}</b></div></div><button class="btn" id="dn">Done</button></div>`);
  $('#dn').onclick = () => { view = 'home'; render(); };
}
function login(mode = 'in') {
  const up = mode === 'up';
  $('#app').innerHTML = `<header class="top"><div class="logo"><i></i>Selamat Bank</div></header><main id="main"></main>`;
  form(`<div class="seg"><button data-m="in" class="${up ? '' : 'on'}">Log in</button><button data-m="up" class="${up ? 'on' : ''}">Create account</button></div>
  ${up ? `<label for="name">Full name</label><input id="name" name="name" autocomplete="name"><label for="phone">Mobile number (for DuitNow)</label><input id="phone" name="phone" inputmode="numeric" autocomplete="tel" placeholder="0123456789">` : ''}
  <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email">
  <label for="password">Password${up ? ' (at least 8 characters)' : ''}</label><input id="password" name="password" type="password" autocomplete="${up ? 'new-password' : 'current-password'}">
  ${up ? `<label for="pin">Choose a 6-digit transaction PIN</label><input id="pin" name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" class="pin"><p class="note">Demo: new accounts start with RM 1,000 of play money.</p>` : ''}`,
    up ? 'Create account' : 'Log in', async o => { me = (await api(up ? '/register' : '/login', 'POST', o)).user; view = 'home'; render(); });
  $$('[data-m]').forEach(b => b.onclick = () => login(b.dataset.m));
}
async function home() {
  const h = await api('/history');
  shell(`<section class="hero"><small>Savings Account-i · Hi, ${esc(me.name)}</small><div class="amt">${rm(me.balance)}</div><div class="acc">Receive via DuitNow: ${esc(me.phone)}</div></section>
  <div class="card"><h3>Recent activity</h3>${rows(h.slice(0, 5))}</div>`);
}
function transfer(mode = 'duitnow') {
  shell();
  form(`<h3>Transfer money</h3><div class="seg" style="margin-top:8px">${[['duitnow', 'DuitNow'], ['interbank', 'Other bank']].map(a => `<button data-m="${a[0]}" class="${mode === a[0] ? 'on' : ''}">${a[1]}</button>`).join('')}</div>
  ${mode === 'interbank' ? `<label for="bank">Bank</label><select id="bank" name="bank">${BANKS.map(b => `<option>${b}</option>`).join('')}</select>` : ''}
  <label for="to">${mode === 'duitnow' ? 'Mobile number' : 'Account number'}</label><input id="to" name="to" inputmode="numeric" autocomplete="off">
  <label for="amount">Amount (RM)</label><input id="amount" name="amount" inputmode="decimal"><label for="note">Payment details</label><input id="note" name="note" maxlength="30">${pinField()}
  <p class="note">${mode === 'interbank' ? 'Interbank fee: RM 0.50. ' : 'No fee. '}Daily limit RM 10,000.</p>`,
    'Send money', async o => done(await api('/transfer', 'POST', { ...o, type: mode })));
  $$('[data-m]').forEach(b => b.onclick = () => transfer(b.dataset.m));
}
function bills() {
  shell();
  form(`<h3>Pay bills</h3><label for="biller">Biller</label><select id="biller" name="biller">${BILLERS.map(b => `<option>${b}</option>`).join('')}</select>
  <label for="account">Bill account number</label><input id="account" name="account" inputmode="numeric" autocomplete="off">
  <label for="amount">Amount (RM)</label><input id="amount" name="amount" inputmode="decimal">${pinField()}`,
    'Pay bill', async o => done(await api('/bill', 'POST', o)));
}
async function topup() {
  const G = await api('/games');
  if (!gm) {
    shell(`<div class="card"><h3>Top up games</h3><p class="note">Pick a game. Credits go straight to your Player ID.</p></div><div class="games">${G.map(g => `<button class="gt" data-g="${esc(g.id)}" style="background-color:${esc(g.color)}"><span>${esc(g.icon)}</span>${esc(g.name)}</button>`).join('')}</div>`);
    return $$('.gt').forEach(b => b.onclick = () => { gm = b.dataset.g; topup(); });
  }
  const g = G.find(x => x.id === gm), F = (await api('/favs')).filter(f => f.game_id === gm); let pack = null;
  shell();
  form(`<button class="q sm" id="bk">← All games</button><h3 style="margin-top:10px">${esc(g.name)}</h3>
  ${F.length ? `<label>Saved IDs</label><div class="chips">${F.map((f, i) => `<span class="chip"><button data-f="${i}">${esc(f.player_id)}${f.zone ? ' (' + esc(f.zone) + ')' : ''}</button><button data-x="${f.id}" aria-label="Remove saved ID">×</button></span>`).join('')}</div>` : ''}
  <label for="playerId">Player ID</label><input id="playerId" name="playerId" inputmode="numeric" autocomplete="off">
  ${g.zone ? `<label for="zoneId">Zone ID</label><input id="zoneId" name="zoneId" inputmode="numeric" maxlength="5" autocomplete="off">` : ''}
  <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" name="save"> Save this ID for next time</label>
  <label>Choose amount</label><div class="packs">${g.packs.map(p => `<button class="pk" data-p="${p.id}"><b>${p.qty.toLocaleString()}</b> ${esc(g.currency)}<small>${rm(p.price_cents)}</small></button>`).join('')}</div>
  <label for="promo">Promo code (optional)</label><input id="promo" name="promo" maxlength="16" autocomplete="off">${pinField()}`,
    'Buy now', async o => { if (!pack) throw new Error('Choose an amount to buy.'); done(await api('/topup', 'POST', { ...o, packId: pack })); });
  $('#bk').onclick = () => { gm = null; topup(); };
  $$('.pk').forEach(b => b.onclick = () => { pack = +b.dataset.p; $$('.pk').forEach(x => x.classList.toggle('on', x === b)); });
  $$('[data-f]').forEach(b => b.onclick = () => { const f = F[+b.dataset.f]; $('#playerId').value = f.player_id; if (g.zone) $('#zoneId').value = f.zone; });
  $$('[data-x]').forEach(b => b.onclick = async () => { await api('/favs/' + b.dataset.x, 'DELETE'); topup(); });
}
async function history() { shell(`<div class="card"><h3>Transaction history</h3>${rows(await api('/history'))}</div>`); }
async function admin() {
  const [G, P] = await Promise.all([api('/games'), api('/admin/promos')]);
  shell(`<div class="card"><h3>Game prices (RM)</h3>${G.map(g => `<label>${esc(g.name)}</label><div class="packs">${g.packs.map(p => `<div class="pk"><b>${p.qty.toLocaleString()}</b> ${esc(g.currency)}<input data-id="${p.id}" inputmode="decimal" value="${(p.price_cents / 100).toFixed(2)}" aria-label="Price for ${p.qty} ${esc(g.currency)}"></div>`).join('')}</div>`).join('')}
  <div class="note" id="msg" role="status">Change a price, then press Tab or tap outside the box to save it.</div></div>
  <div class="card"><h3>Promo codes</h3>${P.map(p => `<div class="row"><div><b>${esc(p.code)}</b><small>${p.pct}% off · used ${p.used} of ${p.max_uses}</small></div><button class="q sm" data-d="${esc(p.code)}">Delete</button></div>`).join('') || '<p class="note">No promo codes yet.</p>'}
  <label for="nc">Code</label><input id="nc" maxlength="16"><label for="np">Discount (%)</label><input id="np" inputmode="numeric"><label for="nm">Max uses</label><input id="nm" inputmode="numeric">
  <div class="err" id="err" role="alert"></div><button class="btn" id="ap">Add code</button></div>`);
  $$('[data-id]').forEach(i => i.onchange = async () => {
    try { await api('/admin/packs/' + i.dataset.id, 'PUT', { price: i.value.trim() }); $('#msg').className = 'note ok'; $('#msg').textContent = 'Price saved.'; }
    catch (e) { $('#msg').className = 'note err'; $('#msg').textContent = e.message; }
  });
  $$('[data-d]').forEach(b => b.onclick = async () => { await api('/admin/promos/' + encodeURIComponent(b.dataset.d), 'DELETE'); admin(); });
  $('#ap').onclick = async () => {
    try { await api('/admin/promos', 'POST', { code: $('#nc').value, pct: $('#np').value, max: $('#nm').value }); admin(); }
    catch (e) { $('#err').textContent = e.message; }
  };
}
function render() {
  if (!me) return login();
  ({ home, transfer, bills, topup, history, admin }[view] || home)().catch(e => { if (me) $('#app').insertAdjacentHTML('afterbegin', `<p class="err" role="alert">${esc(e.message)}</p>`); });
}
['click', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, () => {
  clearTimeout(idle);
  if (me) idle = setTimeout(async () => { await api('/logout', 'POST').catch(() => {}); me = null; login(); }, 300000);
}));
api('/me').then(d => { me = d.user; render(); }).catch(() => login());
