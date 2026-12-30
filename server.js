const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const realBroker = require('./brokers/realBroker');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true, uptime: process.uptime() });
});

const TIMEFRAMES = [60, 300, 900, 1800, 3600, 14400, 86400];

const SYMBOLS = {
  EURUSD: { price: 1.08500, spread: 0.00015, volatility: 0.00022, decimals: 5, contractSize: 100000 },
  GBPUSD: { price: 1.26800, spread: 0.00018, volatility: 0.00028, decimals: 5, contractSize: 100000 },
  XAUUSD: { price: 2650.00, spread: 0.35,    volatility: 0.75,    decimals: 2, contractSize: 100 },
  BTCUSD: { price: 94500.0, spread: 18.0,    volatility: 40.0,    decimals: 2, contractSize: 1 },
  ETHUSD: { price: 3350.00, spread: 1.80,    volatility: 4.50,    decimals: 2, contractSize: 1 },
};

const candles = {};
function initCandles() {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    candles[sym] = {};
    for (const tf of TIMEFRAMES) {
      const currentBucket = Math.floor(nowSec / tf) * tf;
      const list = [];
      let p = cfg.price;
      const stepVol = cfg.volatility * Math.sqrt(tf / 60);
      for (let i = 199; i >= 0; i--) {
        const time = currentBucket - i * tf;
        const open = p;
        const close = Number((open + (Math.random() - 0.5) * stepVol * 2.5).toFixed(cfg.decimals));
        const high = Number((Math.max(open, close) + Math.random() * stepVol).toFixed(cfg.decimals));
        const low = Number((Math.min(open, close) - Math.random() * stepVol).toFixed(cfg.decimals));
        list.push({ time, open, high, low, close });
        p = close;
      }
      list[list.length - 1].close = cfg.price;
      list[list.length - 1].high = Math.max(list[list.length - 1].high, cfg.price);
      list[list.length - 1].low = Math.min(list[list.length - 1].low, cfg.price);
      candles[sym][tf] = list;
    }
  }
}
initCandles();

let db = { accounts: {} };
if (fs.existsSync(DB_FILE)) {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { db = { accounts: {} }; }
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(DB_FILE, JSON.stringify(db, null, 2), () => {});
  }, 400);
}

function normalizeMode(rawMode) {
  return String(rawMode || 'DEMO').toUpperCase() === 'REAL' ? 'REAL' : 'DEMO';
}

function makeAccountKey(rawId, rawMode) {
  const mode = normalizeMode(rawMode);
  const cleanId = String(rawId || (mode === 'REAL' ? 'REAL-1001' : 'DEMO-1001'))
    .trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) || (mode === 'REAL' ? 'REAL-1001' : 'DEMO-1001');
  return { key: `${mode}:${cleanId}`, id: cleanId, mode };
}

function getAccount(rawId, rawMode) {
  const { key, id, mode } = makeAccountKey(rawId, rawMode);
  if (!db.accounts[key]) {
    db.accounts[key] = {
      key, id, mode,
      balance: mode === 'DEMO' ? 10000 : 0,
      leverage: 100,
      nextTicket: 10001,
      positions: [],
      pending: [],
      history: [],
      journal: [{
        time: new Date().toISOString(),
        text: mode === 'DEMO'
          ? `Demo account ${id} initialized with $10,000.00.`
          : `Real account slot ${id} ready for external platform integration.`,
      }],
    };
    scheduleSave();
  }
  return db.accounts[key];
}

function addJournal(acc, text) {
  acc.journal.unshift({ time: new Date().toISOString(), text });
  if (acc.journal.length > 60) acc.journal.length = 60;
}

function calcPositionMetrics(pos) {
  const cfg = SYMBOLS[pos.symbol];
  const bid = cfg.price;
  const ask = Number((cfg.price + cfg.spread).toFixed(cfg.decimals));
  const currentPrice = pos.side === 'BUY' ? bid : ask;
  const diff = pos.side === 'BUY' ? (currentPrice - pos.openPrice) : (pos.openPrice - currentPrice);
  const profit = Number((diff * pos.lots * cfg.contractSize).toFixed(2));
  return { currentPrice, profit };
}

async function computeAccountSnapshot(acc) {
  if (acc.mode === 'REAL') return realBroker.getAccountSnapshot(acc);

  let floatingPnl = 0;
  let usedMargin = 0;
  const positions = acc.positions.map(pos => {
    const { currentPrice, profit } = calcPositionMetrics(pos);
    floatingPnl += profit;
    usedMargin += pos.margin;
    return { ...pos, currentPrice, profit };
  });

  const equity = Number((acc.balance + floatingPnl).toFixed(2));
  const margin = Number(usedMargin.toFixed(2));
  const freeMargin = Number((equity - margin).toFixed(2));
  const marginLevel = margin > 0 ? Number(((equity / margin) * 100).toFixed(2)) : 0;

  return {
    id: acc.id, mode: 'DEMO', connected: true,
    balance: Number(acc.balance.toFixed(2)),
    equity, margin, freeMargin, marginLevel,
    leverage: acc.leverage, positions,
    pending: acc.pending,
    history: acc.history.slice(0, 100),
    journal: acc.journal,
  };
}

function closeDemoPosition(acc, ticket, reason = 'Manual Close') {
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
  addJournal(acc, `#${pos.ticket} ${pos.side} ${pos.lots} ${pos.symbol} closed @ ${currentPrice} (${reason}) P/L: $${profit.toFixed(2)}`);
  scheduleSave();
  return true;
}

function openDemoPosition(acc, { symbol, side, lots, sl = 0, tp = 0 }) {
  const cfg = SYMBOLS[symbol];
  if (!cfg) return { error: 'Invalid symbol' };
  const cleanLots = Math.max(0.01, Math.min(100, Number(lots) || 0.01));
  const bid = cfg.price;
  const ask = Number((cfg.price + cfg.spread).toFixed(cfg.decimals));
  const openPrice = side === 'BUY' ? ask : bid;
  const margin = Number(((openPrice * cleanLots * cfg.contractSize) / acc.leverage).toFixed(2));

  let floatingPnl = 0;
  let usedMargin = 0;
  acc.positions.forEach(p => {
    floatingPnl += calcPositionMetrics(p).profit;
    usedMargin += p.margin;
  });
  const freeMargin = acc.balance + floatingPnl - usedMargin;

  if (margin > freeMargin) return { error: `Insufficient free margin (need $${margin.toFixed(2)})` };

  const pos = {
    ticket: acc.nextTicket++, symbol, side, lots: cleanLots, openPrice,
    sl: Number(sl) || 0, tp: Number(tp) || 0, margin, openTime: new Date().toISOString(),
  };
  acc.positions.push(pos);
  addJournal(acc, `#${pos.ticket} ${side} ${cleanLots} ${symbol} opened @ ${openPrice}`);
  scheduleSave();
  return { pos };
}

app.get('/api/candles', (req, res) => {
  const symbol = String(req.query.symbol || 'EURUSD').toUpperCase();
  const tf = Number(req.query.tf) || 60;
  if (!candles[symbol] || !candles[symbol][tf]) return res.status(400).json({ error: 'Invalid symbol or timeframe' });
  res.json({ symbol, tf, candles: candles[symbol][tf] });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

async function broadcastAccount(accountKey) {
  const acc = db.accounts[accountKey];
  if (!acc) return;
  const snap = await computeAccountSnapshot(acc);
  const payload = JSON.stringify({ type: 'account', account: snap });
  for (const client of wss.clients) {
    if (client.readyState === 1 && client.accountKey === accountKey) client.send(payload);
  }
}

wss.on('connection', async (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  const url = new URL(req.url, `http://${req.headers.host}`);
  const acc = getAccount(url.searchParams.get('account'), url.searchParams.get('mode'));
  ws.accountKey = acc.key;

  const quotes = {};
  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    quotes[sym] = {
      bid: cfg.price,
      ask: Number((cfg.price + cfg.spread).toFixed(cfg.decimals)),
      decimals: cfg.decimals,
      spreadPts: Math.round(cfg.spread * Math.pow(10, cfg.decimals)),
    };
  }
  ws.send(JSON.stringify({ type: 'init', quotes, account: await computeAccountSnapshot(acc) }));

  ws.on('message', async raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const currentAcc = db.accounts[ws.accountKey];
    if (!currentAcc) return;

    if (msg.type === 'switch_account') {
      const nextAcc = getAccount(msg.accountId, msg.mode);
      ws.accountKey = nextAcc.key;
      ws.send(JSON.stringify({ type: 'account', account: await computeAccountSnapshot(nextAcc) }));
      return;
    }

    if (msg.type === 'place_order') {
      if (currentAcc.mode === 'REAL') {
        const res = await realBroker.placeOrder(currentAcc, msg);
        if (res.error) ws.send(JSON.stringify({ type: 'error', message: res.error }));
        else await broadcastAccount(currentAcc.key);
        return;
      }

      const { symbol, orderType, lots, price, sl, tp } = msg;
      const cfg = SYMBOLS[symbol];
      if (!cfg) return;

      if (orderType === 'BUY' || orderType === 'SELL') {
        const res = openDemoPosition(currentAcc, { symbol, side: orderType, lots, sl, tp });
        if (res.error) ws.send(JSON.stringify({ type: 'error', message: res.error }));
        else await broadcastAccount(currentAcc.key);
      } else if (['BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'].includes(orderType)) {
        const triggerPrice = Number(price);
        if (!triggerPrice || triggerPrice <= 0) {
          ws.send(JSON.stringify({ type: 'error', message: 'Enter a valid pending trigger price' }));
          return;
        }
        const pendingOrder = {
          ticket: currentAcc.nextTicket++, symbol, orderType,
          lots: Math.max(0.01, Math.min(100, Number(lots) || 0.01)),
          price: Number(triggerPrice.toFixed(cfg.decimals)),
          sl: Number(sl) || 0, tp: Number(tp) || 0, createdAt: new Date().toISOString(),
        };
        currentAcc.pending.push(pendingOrder);
        addJournal(currentAcc, `#${pendingOrder.ticket} ${orderType} ${pendingOrder.lots} ${symbol} placed @ ${pendingOrder.price}`);
        scheduleSave();
        await broadcastAccount(currentAcc.key);
      }
      return;
    }

    if (msg.type === 'close_position') {
      if (currentAcc.mode === 'REAL') {
        const res = await realBroker.closePosition(currentAcc, msg.ticket);
        if (res.error) ws.send(JSON.stringify({ type: 'error', message: res.error }));
        else await broadcastAccount(currentAcc.key);
        return;
      }
      closeDemoPosition(currentAcc, Number(msg.ticket), 'Manual Close');
      await broadcastAccount(currentAcc.key);
      return;
    }

    if (msg.type === 'cancel_pending') {
      if (currentAcc.mode === 'REAL') {
        const res = await realBroker.cancelPending(currentAcc, msg.ticket);
        if (res.error) ws.send(JSON.stringify({ type: 'error', message: res.error }));
        else await broadcastAccount(currentAcc.key);
        return;
      }
      const idx = currentAcc.pending.findIndex(o => o.ticket === Number(msg.ticket));
      if (idx !== -1) {
        const [removed] = currentAcc.pending.splice(idx, 1);
        addJournal(currentAcc, `#${removed.ticket} ${removed.orderType} cancelled`);
        scheduleSave();
        await broadcastAccount(currentAcc.key);
      }
      return;
    }

    if (msg.type === 'reset_account' && currentAcc.mode === 'DEMO') {
      currentAcc.balance = 10000;
      currentAcc.positions = [];
      currentAcc.pending = [];
      currentAcc.history = [];
      addJournal(currentAcc, `Demo account ${currentAcc.id} reset to $10,000.00`);
      scheduleSave();
      await broadcastAccount(currentAcc.key);
    }
  });
});

const heartbeatInterval = setInterval(() => {
  for (const client of wss.clients) {
    if (!client.isAlive) { client.terminate(); continue; }
    client.isAlive = false;
    client.ping();
  }
}, 30000);

const tickInterval = setInterval(async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const quotes = {};
  const latestBars = {};

  for (const [sym, cfg] of Object.entries(SYMBOLS)) {
    const delta = (Math.random() - 0.5) * cfg.volatility;
    cfg.price = Math.max(cfg.spread * 2, Number((cfg.price + delta).toFixed(cfg.decimals)));
    const bid = cfg.price;
    const ask = Number((cfg.price + cfg.spread).toFixed(cfg.decimals));

    quotes[sym] = {
      bid, ask, decimals: cfg.decimals,
      spreadPts: Math.round(cfg.spread * Math.pow(10, cfg.decimals)),
    };

    latestBars[sym] = {};
    for (const tf of TIMEFRAMES) {
      const list = candles[sym][tf];
      const bucket = Math.floor(nowSec / tf) * tf;
      const last = list[list.length - 1];
      if (last.time === bucket) {
        last.close = bid;
        last.high = Math.max(last.high, bid);
        last.low = Math.min(last.low, bid);
      } else {
        list.push({ time: bucket, open: last.close, high: Math.max(last.close, bid), low: Math.min(last.close, bid), close: bid });
        if (list.length > 300) list.shift();
      }
      latestBars[sym][tf] = list[list.length - 1];
    }
  }

  for (const acc of Object.values(db.accounts)) {
    if (acc.mode !== 'DEMO') continue;

    for (const pos of [...acc.positions]) {
      const q = quotes[pos.symbol];
      if (pos.side === 'BUY') {
        if (pos.sl > 0 && q.bid <= pos.sl) closeDemoPosition(acc, pos.ticket, 'Stop Loss');
        else if (pos.tp > 0 && q.bid >= pos.tp) closeDemoPosition(acc, pos.ticket, 'Take Profit');
      } else {
        if (pos.sl > 0 && q.ask >= pos.sl) closeDemoPosition(acc, pos.ticket, 'Stop Loss');
        else if (pos.tp > 0 && q.ask <= pos.tp) closeDemoPosition(acc, pos.ticket, 'Take Profit');
      }
    }

    for (let i = acc.pending.length - 1; i >= 0; i--) {
      const ord = acc.pending[i];
      const q = quotes[ord.symbol];
      let triggeredSide = null;
      if (ord.orderType === 'BUY_LIMIT' && q.ask <= ord.price) triggeredSide = 'BUY';
      if (ord.orderType === 'BUY_STOP' && q.ask >= ord.price) triggeredSide = 'BUY';
      if (ord.orderType === 'SELL_LIMIT' && q.bid >= ord.price) triggeredSide = 'SELL';
      if (ord.orderType === 'SELL_STOP' && q.bid <= ord.price) triggeredSide = 'SELL';
      if (triggeredSide) {
        acc.pending.splice(i, 1);
        openDemoPosition(acc, { symbol: ord.symbol, side: triggeredSide, lots: ord.lots, sl: ord.sl, tp: ord.tp });
      }
    }
  }

  for (const client of wss.clients) {
    if (client.readyState !== 1) continue;
    const acc = db.accounts[client.accountKey];
    if (!acc) continue;
    const snap = await computeAccountSnapshot(acc);
    client.send(JSON.stringify({ type: 'tick', quotes, latestBars, account: snap }));
  }
}, 500);

function shutdown() {
  clearInterval(heartbeatInterval);
  clearInterval(tickInterval);
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`NexaTrade Terminal running on http://${HOST}:${PORT}`);
});
