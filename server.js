const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const realBroker = require('./brokers/realBroker');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const ADMIN_PIN = process.env.ADMIN_PIN || '1234';
const ENGINE_SECRET = process.env.ENGINE_SECRET || 'nexa-engine-2026';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => res.status(200).json({ ok: true, uptime: process.uptime() }));
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const TIMEFRAMES = [60, 300, 900, 1800, 3600, 14400, 86400, 604800, 2592000];

const SYMBOLS = {
  XAUUSDT: { price: 2652.40, spread: 0.40,    volatility: 0.85,    decimals: 2, contractSize: 100,    quoteType: 'USD', desc: 'Gold vs Tether' },
  XAUUSD:  { price: 2650.00, spread: 0.35,    volatility: 0.78,    decimals: 2, contractSize: 100,    quoteType: 'USD', desc: 'Gold vs US Dollar' },
  EURUSD:  { price: 1.08500, spread: 0.00014, volatility: 0.00022, decimals: 5, contractSize: 100000, quoteType: 'USD', desc: 'Euro vs US Dollar' },
  GBPUSD:  { price: 1.26800, spread: 0.00018, volatility: 0.00028, decimals: 5, contractSize: 100000, quoteType: 'USD', desc: 'Pound vs US Dollar' },
  USDCHF:  { price: 0.87050, spread: 0.00016, volatility: 0.00020, decimals: 5, contractSize: 100000, quoteType: 'BASE_USD', desc: 'US Dollar vs Swiss Franc' },
  USDJPY:  { price: 155.200, spread: 0.018,   volatility: 0.035,   decimals: 3, contractSize: 100000, quoteType: 'BASE_USD', desc: 'US Dollar vs Yen' },
  AUDUSD:  { price: 0.65400, spread: 0.00016, volatility: 0.00020, decimals: 5, contractSize: 100000, quoteType: 'USD', desc: 'Aussie vs US Dollar' },
  USDCAD:  { price: 1.38900, spread: 0.00018, volatility: 0.00022, decimals: 5, contractSize: 100000, quoteType: 'BASE_USD', desc: 'US Dollar vs Loonie' },
  EURJPY:  { price: 168.400, spread: 0.024,   volatility: 0.040,   decimals: 3, contractSize: 100000, quoteType: 'JPY_CROSS', desc: 'Euro vs Yen' },
  BTCUSDT: { price: 94500.0, spread: 18.0,    volatility: 42.0,    decimals: 2, contractSize: 1,      quoteType: 'USD', desc: 'Bitcoin vs Tether' },
  ETHUSDT: { price: 3350.00, spread: 1.80,    volatility: 4.50,    decimals: 2, contractSize: 1,      quoteType: 'USD', desc: 'Ethereum vs Tether' },
  NAS100:  { price: 21150.0, spread: 1.50,    volatility: 5.50,    decimals: 2, contractSize: 1,      quoteType: 'USD', desc: 'US Tech 100 Index' },
  US30:    { price: 43850.0, spread: 2.50,    volatility: 8.50,    decimals: 2, contractSize: 1,      quoteType: 'USD', desc: 'Dow Jones 30 Index' },
};

const dailyStats = {};
const candles = {};
function initCandles() {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    candles[sym] = {};
    dailyStats[sym] = { open: cfg.price, high: cfg.price, low: cfg.price };
    for (const tf of TIMEFRAMES) {
      const currentBucket = Math.floor(nowSec / tf) * tf;
      const list = [];
      let p = cfg.price;
      const stepVol = cfg.volatility * Math.sqrt(Math.min(tf, 86400) / 60);
      for (let i = 199; i >= 0; i--) {
        const time = currentBucket - i * tf;
        const open = p;
        const close = Number((open + (Math.random() - 0.5) * stepVol * 2.2).toFixed(cfg.decimals));
        const high = Number((Math.max(open, close) + Math.random() * stepVol).toFixed(cfg.decimals));
        const low = Number((Math.min(open, close) - Math.random() * stepVol).toFixed(cfg.decimals));
        list.push({ time, open, high, low, close });
        p = close;
      }
      list[list.length - 1].close = cfg.price;
      list[list.length - 1].high = Math.max(list[list.length - 1].high, cfg.price);
      list[list.length - 1].low = Math.min(list[list.length - 1].low, cfg.price);
      candles[sym][tf] = list;
      if (tf === 86400) dailyStats[sym] = { open: list[list.length - 1].open, high: list[list.length - 1].high, low: list[list.length - 1].low };
    }
  }
}
initCandles();

let db = {
  accounts: {},
  admin: {
    botEnabled: false, engineMode: 'BUILT_IN_SCALPER', engineName: 'AlgoScalp',
    targetAccount: 'DEMO:DEMO-1001', symbol: 'XAUUSDT', lotSize: 0.10,
    takeProfitUsd: 3.50, maxLossUsd: 1.00, maxHoldSec: 12,
    maxTrades: 2, intervalSec: 5, direction: 'AUTO', lastTickAt: 0,
  },
};

if (fs.existsSync(DB_FILE)) {
  try {
    const loaded = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (loaded.accounts) db.accounts = loaded.accounts;
    if (loaded.admin) db.admin = { ...db.admin, ...loaded.admin };
  } catch {}
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; fs.writeFile(DB_FILE, JSON.stringify(db, null, 2), () => {}); }, 400);
}

function normalizeMode(rawMode) { return String(rawMode || 'DEMO').toUpperCase() === 'REAL' ? 'REAL' : 'DEMO'; }
function makeAccountKey(rawId, rawMode) {
  const mode = normalizeMode(rawMode);
  const cleanId = String(rawId || (mode === 'REAL' ? 'REAL-1001' : 'DEMO-1001')).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) || (mode === 'REAL' ? 'REAL-1001' : 'DEMO-1001');
  return { key: `${mode}:${cleanId}`, id: cleanId, mode };
}

function getAccount(rawId, rawMode) {
  const { key, id, mode } = makeAccountKey(rawId, rawMode);
  if (!db.accounts[key]) {
    db.accounts[key] = {
      key, id, mode, balance: mode === 'DEMO' ? 10000 : 0,
      deposits: mode === 'DEMO' ? 10000 : 0, withdrawals: 0,
      leverage: 100, nextTicket: 10001,
      profile: {
        name: mode === 'DEMO' ? 'Demo Trader' : 'Real Account',
        email: 'trader@nexatrade.app',
        phone: '+254700000000',
        server: mode === 'DEMO' ? 'NexaTrade-Demo' : 'External-Live',
      },
      positions: [], pending: [], history: [], journal: [], messages: [],
    };
    addMessage(db.accounts[key], 'Welcome', mode === 'DEMO' ? `Demo account ${id} initialized with 10 000.00 USD.` : `Real account ${id} ready for external platform integration.`);
    scheduleSave();
  }
  const acc = db.accounts[key];
  acc.messages = acc.messages || []; acc.journal = acc.journal || []; acc.history = acc.history || [];
  acc.positions = acc.positions || []; acc.pending = acc.pending || [];
  acc.deposits = acc.deposits ?? acc.balance; acc.withdrawals = acc.withdrawals ?? 0;
  acc.profile = acc.profile || { name: 'Demo Trader', email: 'trader@nexatrade.app', phone: '+254700000000', server: 'NexaTrade-Demo' };
  return acc;
}

function addJournal(acc, text) { acc.journal.unshift({ time: new Date().toISOString(), text }); if (acc.journal.length > 80) acc.journal.length = 80; }
function addMessage(acc, title, body) { acc.messages.unshift({ id: Date.now() + Math.random(), time: new Date().toISOString(), title, body }); if (acc.messages.length > 80) acc.messages.length = 80; }

function calcPositionMetrics(pos) {
  const cfg = SYMBOLS[pos.symbol];
  const bid = cfg.price, ask = Number((cfg.price + cfg.spread).toFixed(cfg.decimals));
  const currentPrice = pos.side === 'BUY' ? bid : ask;
  const diff = pos.side === 'BUY' ? (currentPrice - pos.openPrice) : (pos.openPrice - currentPrice);
  let rawProfit = diff * pos.lots * cfg.contractSize;
  if (cfg.quoteType === 'BASE_USD') rawProfit = rawProfit / currentPrice;
  if (cfg.quoteType === 'JPY_CROSS') rawProfit = rawProfit / SYMBOLS.USDJPY.price;
  return { currentPrice, profit: Number(rawProfit.toFixed(2)) };
}

async function computeAccountSnapshot(acc) {
  if (acc.mode === 'REAL') {
    const snap = await realBroker.getAccountSnapshot(acc);
    return { ...snap, profile: acc.profile, deposits: acc.deposits, withdrawals: acc.withdrawals, messages: acc.messages };
  }
  let floatingPnl = 0, usedMargin = 0;
  const positions = acc.positions.map(pos => { const m = calcPositionMetrics(pos); floatingPnl += m.profit; usedMargin += pos.margin; return { ...pos, ...m }; });
  const equity = Number((acc.balance + floatingPnl).toFixed(2));
  const margin = Number(usedMargin.toFixed(2));
  const freeMargin = Number((equity - margin).toFixed(2));
  const marginLevel = margin > 0 ? Number(((equity / margin) * 100).toFixed(2)) : 0;
  return {
    id: acc.id, mode: 'DEMO', connected: true,
    balance: Number(acc.balance.toFixed(2)), equity, margin, freeMargin, marginLevel,
    floatingPnl: Number(floatingPnl.toFixed(2)),
    deposits: Number(acc.deposits.toFixed(2)), withdrawals: Number(acc.withdrawals.toFixed(2)),
    leverage: acc.leverage, profile: acc.profile,
    positions, pending: acc.pending, history: acc.history.slice(0, 200),
    journal: acc.journal, messages: acc.messages,
  };
}

function closeDemoPosition(acc, ticket, reason = 'closed') {
  const idx = acc.positions.findIndex(p => p.ticket === ticket);
  if (idx === -1) return null;
  const pos = acc.positions[idx];
  const { currentPrice, profit } = calcPositionMetrics(pos);
  acc.positions.splice(idx, 1);
  acc.balance = Number((acc.balance + profit).toFixed(2));
  acc.history.unshift({
    ticket: pos.ticket, symbol: pos.symbol, side: pos.side, lots: pos.lots,
    openPrice: pos.openPrice, closePrice: currentPrice, sl: pos.sl, tp: pos.tp,
    openTime: pos.openTime, closeTime: new Date().toISOString(), profit, reason,
  });
  const msg = `#${pos.ticket} ${pos.side.toLowerCase()} ${pos.lots.toFixed(2)} ${pos.symbol} at ${currentPrice} (${reason}) ${profit >= 0 ? '+' : ''}${profit.toFixed(2)} USD`;
  addJournal(acc, msg); addMessage(acc, `Position Closed`, msg); scheduleSave(); return true;
}

function openDemoPosition(acc, { symbol, side, lots, sl = 0, tp = 0, isBot = false }) {
  const cfg = SYMBOLS[symbol];
  if (!cfg) return { error: 'Invalid symbol' };
  const cleanLots = Math.max(0.01, Math.min(100, Number(lots) || 0.01));
  const bid = cfg.price, ask = Number((cfg.price + cfg.spread).toFixed(cfg.decimals));
  const openPrice = side === 'BUY' ? ask : bid;
  let notionalUsd = openPrice * cleanLots * cfg.contractSize;
  if (cfg.quoteType === 'BASE_USD') notionalUsd = cleanLots * cfg.contractSize;
  if (cfg.quoteType === 'JPY_CROSS') notionalUsd = (openPrice * cleanLots * cfg.contractSize) / SYMBOLS.USDJPY.price;
  const margin = Number((notionalUsd / acc.leverage).toFixed(2));
  let floatingPnl = 0, usedMargin = 0;
  acc.positions.forEach(p => { floatingPnl += calcPositionMetrics(p).profit; usedMargin += p.margin; });
  if (margin > (acc.balance + floatingPnl - usedMargin)) return { error: `Insufficient free margin (need $${margin.toFixed(2)})` };

  const pos = {
    ticket: acc.nextTicket++, symbol, side, lots: cleanLots, openPrice,
    sl: Number(sl) || 0, tp: Number(tp) || 0, margin,
    openTime: new Date().toISOString(), openTimeMs: Date.now(), isBot: Boolean(isBot),
  };
  acc.positions.push(pos);
  const msg = `#${pos.ticket} ${side.toLowerCase()} ${cleanLots.toFixed(2)} ${symbol} at ${openPrice}`;
  addJournal(acc, msg); addMessage(acc, `Order Executed`, msg); scheduleSave(); return { pos };
}

app.get('/api/candles', (req, res) => {
  const symbol = String(req.query.symbol || 'XAUUSDT').toUpperCase();
  const tf = Number(req.query.tf) || 60;
  if (!candles[symbol] || !candles[symbol][tf]) return res.status(400).json({ error: 'Invalid symbol or timeframe' });
  res.json({ symbol, tf, candles: candles[symbol][tf] });
});

function checkAdminPin(req, res) {
  const pin = req.headers['x-admin-pin'] || req.body?.pin || req.query?.pin;
  if (String(pin) !== String(ADMIN_PIN)) { res.status(401).json({ error: 'Invalid Admin PIN' }); return false; }
  return true;
}

app.get('/api/admin/state', (req, res) => {
  if (!checkAdminPin(req, res)) return;
  const accounts = Object.values(db.accounts).map(a => ({ key: a.key, id: a.id, mode: a.mode, balance: a.balance, deposits: a.deposits, withdrawals: a.withdrawals, openTrades: a.positions.length, profile: a.profile }));
  res.json({ admin: db.admin, symbols: Object.keys(SYMBOLS), accounts, engineSecretHint: ENGINE_SECRET });
});

app.post('/api/admin/config', async (req, res) => {
  if (!checkAdminPin(req, res)) return;
  const b = req.body || {};
  if (typeof b.botEnabled === 'boolean') db.admin.botEnabled = b.botEnabled;
  if (['BUILT_IN_SCALPER', 'THIRD_PARTY_ENGINE'].includes(b.engineMode)) db.admin.engineMode = b.engineMode;
  if (b.targetAccount && db.accounts[b.targetAccount]) db.admin.targetAccount = b.targetAccount;
  if (b.symbol && SYMBOLS[b.symbol]) db.admin.symbol = b.symbol;
  if (b.lotSize !== undefined) db.admin.lotSize = Math.max(0.01, Math.min(50, Number(b.lotSize) || 0.01));
  if (b.takeProfitUsd !== undefined) db.admin.takeProfitUsd = Math.max(0, Number(b.takeProfitUsd) || 0);
  if (b.maxLossUsd !== undefined) db.admin.maxLossUsd = Math.max(0.1, Number(b.maxLossUsd) || 1);
  if (b.maxHoldSec !== undefined) db.admin.maxHoldSec = Math.max(2, Math.min(3600, Number(b.maxHoldSec) || 12));
  if (b.maxTrades !== undefined) db.admin.maxTrades = Math.max(1, Math.min(20, Number(b.maxTrades) || 1));
  if (b.intervalSec !== undefined) db.admin.intervalSec = Math.max(1, Math.min(300, Number(b.intervalSec) || 5));
  if (['AUTO', 'BUY_ONLY', 'SELL_ONLY'].includes(b.direction)) db.admin.direction = b.direction;
  scheduleSave();
  res.json({ ok: true, admin: db.admin });
});

app.post('/api/admin/action', async (req, res) => {
  if (!checkAdminPin(req, res)) return;
  const { accountKey, action, amount, symbol, lots, profit, profile } = req.body || {};
  const acc = db.accounts[accountKey || db.admin.targetAccount];
  if (!acc || acc.mode !== 'DEMO') return res.status(400).json({ error: 'Target DEMO account not found' });

  if (action === 'SET_BALANCE') {
    const amt = Math.max(0, Number(amount) || 0);
    acc.balance = amt; acc.deposits = amt; acc.withdrawals = 0;
  } else if (action === 'DEPOSIT') {
    const amt = Math.max(1, Number(amount) || 100);
    acc.balance = Number((acc.balance + amt).toFixed(2));
    acc.deposits = Number((acc.deposits + amt).toFixed(2));
    addMessage(acc, 'Deposit', `Demo deposit of +${amt.toFixed(2)} USD completed.`);
  } else if (action === 'WITHDRAW') {
    const amt = Math.min(acc.balance, Math.max(1, Number(amount) || 100));
    acc.balance = Number((acc.balance - amt).toFixed(2));
    acc.withdrawals = Number((acc.withdrawals + amt).toFixed(2));
    addMessage(acc, 'Withdrawal', `Demo withdrawal of -${amt.toFixed(2)} USD processed.`);
  } else if (action === 'UPDATE_PROFILE' && profile) {
    acc.profile = { ...acc.profile, ...profile };
  } else if (action === 'FORCE_BUY' || action === 'FORCE_SELL') {
    const sym = SYMBOLS[symbol] ? symbol : db.admin.symbol;
    const r = openDemoPosition(acc, { symbol: sym, side: action === 'FORCE_BUY' ? 'BUY' : 'SELL', lots: lots || db.admin.lotSize, isBot: true });
    if (r.error) return res.status(400).json({ error: r.error });
  } else if (action === 'ADD_SCALP_HISTORY') {
    const sym = SYMBOLS[symbol] ? symbol : db.admin.symbol;
    const cfg = SYMBOLS[sym];
    const pft = Number(profit) || 2.50;
    const cleanLots = Number(lots) || db.admin.lotSize;
    const side = pft >= 0 ? 'BUY' : 'SELL';
    const openPx = cfg.price;
    const deltaPx = pft / (cleanLots * cfg.contractSize || 1);
    const closePx = Number((openPx + (side === 'BUY' ? deltaPx : -deltaPx)).toFixed(cfg.decimals));
    acc.balance = Number((acc.balance + pft).toFixed(2));
    acc.history.unshift({
      ticket: acc.nextTicket++, symbol: sym, side, lots: cleanLots,
      openPrice: openPx, closePrice: closePx, sl: 0, tp: 0,
      openTime: new Date(Date.now() - 8000).toISOString(), closeTime: new Date().toISOString(),
      profit: Number(pft.toFixed(2)), reason: 'scalp',
    });
  } else if (action === 'CLEAR_HISTORY') {
    acc.history = [];
  } else if (action === 'CLOSE_ALL') {
    for (const p of [...acc.positions]) closeDemoPosition(acc, p.ticket, 'closed');
  }
  scheduleSave(); await broadcastAccount(acc.key); res.json({ ok: true });
});

app.post('/api/engine/signal', async (req, res) => {
  const { secret, accountId = 'DEMO-1001', mode = 'DEMO', action, symbol, lots, sl = 0, tp = 0, ticket } = req.body || {};
  if (String(secret) !== String(ENGINE_SECRET)) return res.status(401).json({ error: 'Invalid ENGINE_SECRET' });
  const acc = getAccount(accountId, mode);
  if (acc.mode === 'REAL') {
    const r = await realBroker.placeOrder(acc, { symbol, orderType: action, lots, sl, tp });
    return r.error ? res.status(400).json(r) : res.json({ ok: true });
  }
  const sym = SYMBOLS[symbol] ? symbol : db.admin.symbol, lotVal = lots || db.admin.lotSize;
  if (action === 'BUY' || action === 'SELL') {
    const r = openDemoPosition(acc, { symbol: sym, side: action, lots: lotVal, sl, tp, isBot: true });
    if (r.error) return res.status(400).json({ error: r.error });
  } else if (action === 'CLOSE_ALL') {
    for (const p of [...acc.positions]) closeDemoPosition(acc, p.ticket, 'tp');
  } else if (action === 'CLOSE_TICKET' && ticket) {
    closeDemoPosition(acc, Number(ticket), 'closed');
  } else return res.status(400).json({ error: 'Unsupported action' });
  await broadcastAccount(acc.key);
  res.json({ ok: true, account: acc.id, positions: acc.positions.length });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

async function broadcastAccount(accountKey) {
  const acc = db.accounts[accountKey];
  if (!acc) return;
  const payload = JSON.stringify({ type: 'account', account: await computeAccountSnapshot(acc) });
  for (const client of wss.clients) if (client.readyState === 1 && client.accountKey === accountKey) client.send(payload);
}

function buildQuotesSnapshot() {
  const quotes = {};
  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    const st = dailyStats[sym];
    const chgPct = st.open > 0 ? Number((((cfg.price - st.open) / st.open) * 100).toFixed(2)) : 0;
    quotes[sym] = { bid: cfg.price, ask: Number((cfg.price + cfg.spread).toFixed(cfg.decimals)), decimals: cfg.decimals, spreadPts: Math.round(cfg.spread * Math.pow(10, cfg.decimals)), high: st.high, low: st.low, chgPct, desc: cfg.desc };
  }
  return quotes;
}

wss.on('connection', async (ws, req) => {
  ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
  const url = new URL(req.url, `http://${req.headers.host}`);
  const acc = getAccount(url.searchParams.get('account'), url.searchParams.get('mode'));
  ws.accountKey = acc.key;
  ws.send(JSON.stringify({ type: 'init', quotes: buildQuotesSnapshot(), account: await computeAccountSnapshot(acc) }));

  ws.on('message', async raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const currentAcc = db.accounts[ws.accountKey]; if (!currentAcc) return;
    if (msg.type === 'switch_account') { const nextAcc = getAccount(msg.accountId, msg.mode); ws.accountKey = nextAcc.key; ws.send(JSON.stringify({ type: 'account', account: await computeAccountSnapshot(nextAcc) })); return; }
    if (msg.type === 'demo_cashflow' && currentAcc.mode === 'DEMO') {
      const amt = Math.max(1, Number(msg.amount) || 0);
      if (msg.kind === 'DEPOSIT') {
        currentAcc.balance = Number((currentAcc.balance + amt).toFixed(2));
        currentAcc.deposits = Number((currentAcc.deposits + amt).toFixed(2));
        addMessage(currentAcc, 'Deposit', `Demo deposit +${amt.toFixed(2)} USD`);
      } else if (msg.kind === 'WITHDRAW' && amt <= currentAcc.balance) {
        currentAcc.balance = Number((currentAcc.balance - amt).toFixed(2));
        currentAcc.withdrawals = Number((currentAcc.withdrawals + amt).toFixed(2));
        addMessage(currentAcc, 'Withdrawal', `Demo withdrawal -${amt.toFixed(2)} USD`);
      }
      scheduleSave(); await broadcastAccount(currentAcc.key); return;
    }
    if (msg.type === 'place_order') {
      if (currentAcc.mode === 'REAL') { const r = await realBroker.placeOrder(currentAcc, msg); if (r.error) ws.send(JSON.stringify({ type: 'error', message: r.error })); else await broadcastAccount(currentAcc.key); return; }
      const { symbol, orderType, lots, price, sl, tp } = msg, cfg = SYMBOLS[symbol]; if (!cfg) return;
      if (orderType === 'BUY' || orderType === 'SELL') {
        const r = openDemoPosition(currentAcc, { symbol, side: orderType, lots, sl, tp, isBot: false });
        if (r.error) ws.send(JSON.stringify({ type: 'error', message: r.error })); else await broadcastAccount(currentAcc.key);
      } else if (['BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'].includes(orderType)) {
        const triggerPrice = Number(price);
        if (!triggerPrice || triggerPrice <= 0) { ws.send(JSON.stringify({ type: 'error', message: 'Enter valid trigger price' })); return; }
        const pendingOrder = { ticket: currentAcc.nextTicket++, symbol, orderType, lots: Math.max(0.01, Math.min(100, Number(lots) || 0.01)), price: Number(triggerPrice.toFixed(cfg.decimals)), sl: Number(sl) || 0, tp: Number(tp) || 0, createdAt: new Date().toISOString() };
        currentAcc.pending.push(pendingOrder); addJournal(currentAcc, `#${pendingOrder.ticket} ${orderType} ${pendingOrder.lots} ${symbol} @ ${pendingOrder.price}`);
        scheduleSave(); await broadcastAccount(currentAcc.key);
      }
      return;
    }
    if (msg.type === 'modify_position' && currentAcc.mode === 'DEMO') {
      const pos = currentAcc.positions.find(p => p.ticket === Number(msg.ticket));
      if (pos) { pos.sl = Number(msg.sl) || 0; pos.tp = Number(msg.tp) || 0; scheduleSave(); await broadcastAccount(currentAcc.key); }
      return;
    }
    if (msg.type === 'close_position') {
      if (currentAcc.mode === 'REAL') { const r = await realBroker.closePosition(currentAcc, msg.ticket); if (r.error) ws.send(JSON.stringify({ type: 'error', message: r.error })); else await broadcastAccount(currentAcc.key); return; }
      closeDemoPosition(currentAcc, Number(msg.ticket), 'closed'); await broadcastAccount(currentAcc.key); return;
    }
    if (msg.type === 'close_all' && currentAcc.mode === 'DEMO') { for (const p of [...currentAcc.positions]) closeDemoPosition(currentAcc, p.ticket, 'closed'); await broadcastAccount(currentAcc.key); return; }
    if (msg.type === 'cancel_pending') {
      if (currentAcc.mode === 'REAL') { const r = await realBroker.cancelPending(currentAcc, msg.ticket); if (r.error) ws.send(JSON.stringify({ type: 'error', message: r.error })); else await broadcastAccount(currentAcc.key); return; }
      const idx = currentAcc.pending.findIndex(o => o.ticket === Number(msg.ticket));
      if (idx !== -1) { currentAcc.pending.splice(idx, 1); scheduleSave(); await broadcastAccount(currentAcc.key); }
      return;
    }
    if (msg.type === 'reset_account' && currentAcc.mode === 'DEMO') {
      currentAcc.balance = 10000; currentAcc.deposits = 10000; currentAcc.withdrawals = 0;
      currentAcc.positions = []; currentAcc.pending = []; currentAcc.history = [];
      addMessage(currentAcc, 'Account Reset', 'Demo balance restored to 10 000.00 USD'); scheduleSave(); await broadcastAccount(currentAcc.key);
    }
  });
});

getAccount('DEMO-1001', 'DEMO');
const heartbeatInterval = setInterval(() => { for (const c of wss.clients) { if (!c.isAlive) { c.terminate(); continue; } c.isAlive = false; c.ping(); } }, 30000);

const tickInterval = setInterval(async () => {
  const nowMs = Date.now(), nowSec = Math.floor(nowMs / 1000), latestBars = {};
  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    cfg.price = Math.max(cfg.spread * 2, Number((cfg.price + (Math.random() - 0.5) * cfg.volatility).toFixed(cfg.decimals)));
    const bid = cfg.price; dailyStats[sym].high = Math.max(dailyStats[sym].high, bid); dailyStats[sym].low = Math.min(dailyStats[sym].low, bid);
    latestBars[sym] = {};
    for (const tf of TIMEFRAMES) {
      const list = candles[sym][tf], bucket = Math.floor(nowSec / tf) * tf, last = list[list.length - 1];
      if (last.time === bucket) { last.close = bid; last.high = Math.max(last.high, bid); last.low = Math.min(last.low, bid); }
      else { list.push({ time: bucket, open: last.close, high: Math.max(last.close, bid), low: Math.min(last.close, bid), close: bid }); if (list.length > 300) list.shift(); }
      latestBars[sym][tf] = list[list.length - 1];
    }
  }
  const quotes = buildQuotesSnapshot();
  const admin = db.admin;

  for (const acc of Object.values(db.accounts)) {
    if (acc.mode !== 'DEMO') continue;
    for (const pos of [...acc.positions]) {
      const q = quotes[pos.symbol];
      if (pos.side === 'BUY') {
        if (pos.sl > 0 && q.bid <= pos.sl) { closeDemoPosition(acc, pos.ticket, 'sl'); continue; }
        if (pos.tp > 0 && q.bid >= pos.tp) { closeDemoPosition(acc, pos.ticket, 'tp'); continue; }
      } else {
        if (pos.sl > 0 && q.ask >= pos.sl) { closeDemoPosition(acc, pos.ticket, 'sl'); continue; }
        if (pos.tp > 0 && q.ask <= pos.tp) { closeDemoPosition(acc, pos.ticket, 'tp'); continue; }
      }
      if (pos.isBot) {
        const { profit } = calcPositionMetrics(pos);
        if (admin.maxLossUsd > 0 && profit <= -Math.abs(admin.maxLossUsd)) { closeDemoPosition(acc, pos.ticket, 'sl'); continue; }
        if (admin.takeProfitUsd > 0 && profit >= admin.takeProfitUsd) { closeDemoPosition(acc, pos.ticket, 'tp'); continue; }
        if (admin.maxHoldSec > 0 && (nowMs - (pos.openTimeMs || nowMs)) >= admin.maxHoldSec * 1000) {
          closeDemoPosition(acc, pos.ticket, profit >= 0 ? 'tp' : 'closed');
        }
      }
    }
    for (let i = acc.pending.length - 1; i >= 0; i--) {
      const ord = acc.pending[i], q = quotes[ord.symbol]; let triggeredSide = null;
      if (ord.orderType === 'BUY_LIMIT' && q.ask <= ord.price) triggeredSide = 'BUY';
      if (ord.orderType === 'BUY_STOP' && q.ask >= ord.price) triggeredSide = 'BUY';
      if (ord.orderType === 'SELL_LIMIT' && q.bid >= ord.price) triggeredSide = 'SELL';
      if (ord.orderType === 'SELL_STOP' && q.bid <= ord.price) triggeredSide = 'SELL';
      if (triggeredSide) { acc.pending.splice(i, 1); openDemoPosition(acc, { symbol: ord.symbol, side: triggeredSide, lots: ord.lots, sl: ord.sl, tp: ord.tp, isBot: false }); }
    }
  }

  if (admin.botEnabled && admin.engineMode === 'BUILT_IN_SCALPER') {
    const targetAcc = db.accounts[admin.targetAccount];
    if (targetAcc && targetAcc.mode === 'DEMO' && (nowMs - admin.lastTickAt) >= admin.intervalSec * 1000) {
      admin.lastTickAt = nowMs;
      const cfg = SYMBOLS[admin.symbol], m1 = candles[admin.symbol]?.[60];
      if (cfg && m1 && m1.length >= 3) {
        if (targetAcc.positions.filter(p => p.isBot).length < admin.maxTrades) {
          let side = m1[m1.length - 1].close >= m1[m1.length - 2].close ? 'BUY' : 'SELL';
          if (admin.direction === 'BUY_ONLY') side = 'BUY';
          if (admin.direction === 'SELL_ONLY') side = 'SELL';
          openDemoPosition(targetAcc, { symbol: admin.symbol, side, lots: admin.lotSize, isBot: true });
        }
      }
    }
  }

  for (const client of wss.clients) {
    if (client.readyState !== 1) continue;
    const acc = db.accounts[client.accountKey]; if (!acc) continue;
    client.send(JSON.stringify({ type: 'tick', quotes, latestBars, account: await computeAccountSnapshot(acc) }));
  }
}, 500);

function shutdown() { clearInterval(heartbeatInterval); clearInterval(tickInterval); server.close(() => process.exit(0)); }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
server.listen(PORT, HOST, () => console.log(`NexaTrade running on http://${HOST}:${PORT}`));
