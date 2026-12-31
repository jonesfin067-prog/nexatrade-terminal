let accountMode = localStorage.getItem('nexatrade_mode') || 'DEMO';
let accountId = localStorage.getItem('nexatrade_account') || 'DEMO-1001';
let modalSelectedMode = accountMode;
let activeSymbol = 'XAUUSDT';
let timeframe = 60;
let quotes = {}, prevBids = {}, currentAccount = null, currentCandles = [], ws = null, deferredPrompt = null;
let advancedQuotes = false, historyFilter = 'all', seenMessages = Number(localStorage.getItem('nexatrade_seen_msgs') || '0');
let activeTab = 'positions', crosshairOn = true, modifyTicket = null;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; });
document.getElementById('install-btn').addEventListener('click', async () => {
  if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; }
  else alert('Install App:\n- iPhone/iPad: Share -> Add to Home Screen\n- Android/PC: Browser Menu -> Install app');
});

const RADIAL_TFS = [
  { label: 'M1', tf: 60 }, { label: 'M5', tf: 300 }, { label: 'M15', tf: 900 },
  { label: 'M30', tf: 1800 }, { label: 'H1', tf: 3600 }, { label: 'H4', tf: 14400 },
  { label: 'D1', tf: 86400 }, { label: 'W1', tf: 604800 }, { label: 'MN', tf: 2592000 },
];
const radialRing = document.getElementById('radial-ring');
RADIAL_TFS.forEach((item, idx) => {
  const angle = (idx / RADIAL_TFS.length) * Math.PI * 2 - Math.PI / 2, r = 92;
  const btn = document.createElement('button');
  btn.className = 'rw-tf'; btn.dataset.tf = item.tf; btn.textContent = item.label;
  btn.style.left = `${128 + Math.cos(angle) * r}px`; btn.style.top = `${128 + Math.sin(angle) * r}px`;
  btn.onclick = e => { e.stopPropagation(); selectTimeframe(item.tf); document.getElementById('radial-wheel').classList.add('hidden'); };
  radialRing.appendChild(btn);
});

function syncTimeframeButtons() {
  document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.tf) === timeframe));
  document.querySelectorAll('.rw-tf').forEach(b => b.classList.toggle('active', Number(b.dataset.tf) === timeframe));
}
function selectTimeframe(tf) { timeframe = tf; syncTimeframeButtons(); loadCandles(activeSymbol, tf); }

const chart = LightweightCharts.createChart(document.getElementById('chart'), {
  autoSize: true,
  layout: { background: { color: '#0d1117' }, textColor: '#8b949e' },
  grid: { vertLines: { color: '#1b2028' }, horzLines: { color: '#1b2028' } },
  crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#262c36' },
  rightPriceScale: { borderColor: '#262c36' },
});
const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
const ema20Series = chart.addSeries(LightweightCharts.LineSeries, { color: '#4fc3f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const sma50Series = chart.addSeries(LightweightCharts.LineSeries, { color: '#f0b429', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const bbUpSeries = chart.addSeries(LightweightCharts.LineSeries, { color: '#a855f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const bbLowSeries = chart.addSeries(LightweightCharts.LineSeries, { color: '#a855f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });

const chartEl = document.getElementById('chart');
let tapStart = null;
chartEl.addEventListener('pointerdown', e => { tapStart = { x: e.clientX, y: e.clientY, t: Date.now() }; });
chartEl.addEventListener('pointerup', e => {
  if (!tapStart) return;
  const dist = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y), dur = Date.now() - tapStart.t;
  tapStart = null;
  if (dist < 8 && dur < 320) { syncTimeframeButtons(); document.getElementById('radial-wheel').classList.remove('hidden'); }
});
document.getElementById('radial-wheel').addEventListener('click', e => { if (e.target.id === 'radial-wheel') e.target.classList.add('hidden'); });
document.getElementById('rw-close').onclick = () => document.getElementById('radial-wheel').classList.add('hidden');
document.getElementById('rw-crosshair').onclick = () => { toggleCrosshair(); document.getElementById('radial-wheel').classList.add('hidden'); };
document.getElementById('rw-ind').onclick = () => { document.getElementById('radial-wheel').classList.add('hidden'); document.getElementById('ind-modal').classList.remove('hidden'); };
document.getElementById('rw-order').onclick = () => { document.getElementById('radial-wheel').classList.add('hidden'); if (window.innerWidth <= 860) switchMobileTab('ticket'); };

function toggleCrosshair() {
  crosshairOn = !crosshairOn;
  document.getElementById('crosshair-btn').classList.toggle('active', crosshairOn);
  chart.applyOptions({ crosshair: { mode: crosshairOn ? LightweightCharts.CrosshairMode.Normal : 2 } });
}
document.getElementById('crosshair-btn').onclick = toggleCrosshair;
document.getElementById('chart-oct-btn').onclick = () => document.getElementById('oct-bar').classList.toggle('hidden');
document.getElementById('ind-toggle-btn').onclick = () => document.getElementById('ind-modal').classList.remove('hidden');
document.getElementById('chart-ind-btn').onclick = () => document.getElementById('ind-modal').classList.remove('hidden');
document.getElementById('close-ind-btn').onclick = () => document.getElementById('ind-modal').classList.add('hidden');
document.getElementById('save-ind-btn').onclick = () => { computeIndicators(); document.getElementById('ind-modal').classList.add('hidden'); };

function computeIndicators() {
  if (!currentCandles.length) return;
  if (document.getElementById('chk-ema20').checked) {
    const k = 2 / 21; let ema = currentCandles[0].close;
    ema20Series.setData(currentCandles.map(c => { ema = c.close * k + ema * (1 - k); return { time: c.time, value: ema }; }));
  } else ema20Series.setData([]);
  if (document.getElementById('chk-sma50').checked) {
    const out = [];
    for (let i = 49; i < currentCandles.length; i++) { let s = 0; for (let j = i - 49; j <= i; j++) s += currentCandles[j].close; out.push({ time: currentCandles[i].time, value: s / 50 }); }
    sma50Series.setData(out);
  } else sma50Series.setData([]);
  if (document.getElementById('chk-bb').checked) {
    const up = [], low = [];
    for (let i = 19; i < currentCandles.length; i++) {
      let s = 0; for (let j = i - 19; j <= i; j++) s += currentCandles[j].close;
      const mean = s / 20; let sq = 0; for (let j = i - 19; j <= i; j++) sq += Math.pow(currentCandles[j].close - mean, 2);
      const sd = Math.sqrt(sq / 20); up.push({ time: currentCandles[i].time, value: mean + 2 * sd }); low.push({ time: currentCandles[i].time, value: mean - 2 * sd });
    }
    bbUpSeries.setData(up); bbLowSeries.setData(low);
  } else { bbUpSeries.setData([]); bbLowSeries.setData([]); }
}

let bidLine = null, askLine = null, orderPriceLines = [];
function updateQuoteLines() {
  const q = quotes[activeSymbol]; if (!q) return;
  if (!bidLine) {
    bidLine = candleSeries.createPriceLine({ price: q.bid, color: '#8b949e', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: 'Bid' });
    askLine = candleSeries.createPriceLine({ price: q.ask, color: '#f85149', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: true, title: 'Ask' });
  } else { bidLine.applyOptions({ price: q.bid }); askLine.applyOptions({ price: q.ask }); }
}

function redrawPositionLines() {
  orderPriceLines.forEach(line => candleSeries.removePriceLine(line)); orderPriceLines = [];
  if (!currentAccount) return;
  currentAccount.positions.filter(p => p.symbol === activeSymbol).forEach(p => {
    orderPriceLines.push(candleSeries.createPriceLine({ price: p.openPrice, color: p.side === 'BUY' ? '#2ea043' : '#f85149', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Solid, axisLabelVisible: true, title: `#${p.ticket} ${p.side} ${p.lots}` }));
    if (p.sl > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.sl, color: '#da3633', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: `SL #${p.ticket}` }));
    if (p.tp > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.tp, color: '#3fb950', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: `TP #${p.ticket}` }));
  });
}

async function loadCandles(symbol, tf) {
  activeSymbol = symbol; timeframe = tf;
  const sel = document.getElementById('order-symbol');
  if (sel.querySelector(`option[value="${symbol}"]`)) sel.value = symbol;
  const res = await fetch(`/api/candles?symbol=${symbol}&tf=${tf}`);
  const data = await res.json();
  currentCandles = data.candles || [];
  const dec = quotes[symbol]?.decimals ?? 2;
  candleSeries.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: Number((1 / Math.pow(10, dec)).toFixed(dec)) } });
  candleSeries.setData(currentCandles); computeIndicators(); chart.timeScale().fitContent();
  updateQuoteLines(); redrawPositionLines(); renderMarketWatch(); updateOverlay();
}

document.getElementById('quotes-mode-btn').onclick = () => {
  advancedQuotes = !advancedQuotes;
  document.getElementById('quotes-mode-btn').textContent = advancedQuotes ? 'Simple' : 'Advanced';
  renderMarketWatch();
};

function renderMarketWatch() {
  const sel = document.getElementById('order-symbol');
  if (!sel.options.length && Object.keys(quotes).length) { sel.innerHTML = Object.keys(quotes).map(s => `<option value="${s}">${s}</option>`).join(''); sel.value = activeSymbol; }
  const list = document.getElementById('market-list'); list.innerHTML = '';
  Object.entries(quotes).forEach(([sym, q]) => {
    const prev = prevBids[sym] ?? q.bid, cls = q.bid > prev ? 'up' : (q.bid < prev ? 'down' : '');
    prevBids[sym] = q.bid;
    const row = document.createElement('div'); row.className = `mw-row ${sym === activeSymbol ? 'active' : ''}`;
    row.onclick = () => { loadCandles(sym, timeframe); if (window.innerWidth <= 860) switchMobileTab('chart'); };
    const sub = advancedQuotes ? `<span class="sym-sub">L:${q.low.toFixed(q.decimals)} H:${q.high.toFixed(q.decimals)} (${q.chgPct >= 0 ? '+' : ''}${q.chgPct}%)</span>` : `<span class="sym-sub">${q.desc || ''}</span>`;
    row.innerHTML = `<span><span class="sym">${sym}</span>${sub}</span><span class="${cls}">${q.bid.toFixed(q.decimals)}</span><span class="${cls}">${q.ask.toFixed(q.decimals)}</span><span>${q.spreadPts}</span>`;
    list.appendChild(row);
  });
  const orderSym = sel.value || activeSymbol;
  if (quotes[orderSym]) { document.getElementById('btn-sell-price').textContent = quotes[orderSym].bid.toFixed(quotes[orderSym].decimals); document.getElementById('btn-buy-price').textContent = quotes[orderSym].ask.toFixed(quotes[orderSym].decimals); }
  if (quotes[activeSymbol]) { document.getElementById('oct-sell-px').textContent = quotes[activeSymbol].bid.toFixed(quotes[activeSymbol].decimals); document.getElementById('oct-buy-px').textContent = quotes[activeSymbol].ask.toFixed(quotes[activeSymbol].decimals); }
}

function updateOverlay() {
  const q = quotes[activeSymbol]; if (!q) return;
  const tfLabel = RADIAL_TFS.find(t => t.tf === timeframe)?.label || 'M1';
  document.getElementById('chart-overlay').textContent = `${activeSymbol} | ${tfLabel} | Bid: ${q.bid.toFixed(q.decimals)} | Ask: ${q.ask.toFixed(q.decimals)}`;
}

function renderHistory(acc) {
  const now = Date.now();
  const filtered = acc.history.filter(h => {
    const t = new Date(h.closeTime).getTime();
    if (historyFilter === 'today') return now - t <= 86400000;
    if (historyFilter === 'week') return now - t <= 7 * 86400000;
    if (historyFilter === 'month') return now - t <= 30 * 86400000;
    return true;
  });
  let net = 0; const histBody = document.getElementById('history-tbody'); histBody.innerHTML = '';
  filtered.forEach(h => {
    net += h.profit; const dec = quotes[h.symbol]?.decimals ?? 2;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>#${h.ticket}</td><td>${h.symbol}</td><td class="${h.side === 'BUY' ? 'up' : 'down'}">${h.side}</td><td>${h.lots.toFixed(2)}</td><td>${h.openPrice.toFixed(dec)}</td><td>${h.closePrice.toFixed(dec)}</td><td>${h.source || 'Manual'}</td><td>${h.reason}</td><td class="${h.profit >= 0 ? 'up' : 'down'}">$${h.profit.toFixed(2)}</td>`;
    histBody.appendChild(tr);
  });
  const netEl = document.getElementById('hist-net'); netEl.textContent = `$${net.toFixed(2)}`; netEl.className = net >= 0 ? 'up' : 'down';
}

function renderAccount(acc) {
  const prevPositionsCount = currentAccount ? currentAccount.positions.length : -1;
  currentAccount = acc;
  const badge = document.getElementById('account-badge');
  badge.textContent = `${acc.mode} | ${acc.id}`;
  badge.classList.toggle('demo-pill', acc.mode === 'DEMO'); badge.classList.toggle('real-pill', acc.mode === 'REAL');
  document.getElementById('real-banner').classList.toggle('hidden', !(acc.mode === 'REAL' && !acc.connected));
  document.getElementById('acc-balance').textContent = `$${acc.balance.toFixed(2)}`;
  document.getElementById('acc-equity').textContent = `$${acc.equity.toFixed(2)}`;
  document.getElementById('acc-margin').textContent = `$${acc.margin.toFixed(2)}`;
  document.getElementById('acc-free').textContent = `$${acc.freeMargin.toFixed(2)}`;
  document.getElementById('acc-level').textContent = `${acc.marginLevel.toFixed(2)}%`;

  const bot = acc.bot || {}, botPill = document.getElementById('bot-status-pill');
  botPill.textContent = bot.botEnabled ? `BOT: SCALPING (${bot.lotSize})` : 'BOT: PAUSED';
  botPill.className = `bot-pill ${bot.botEnabled ? 'bot-on' : 'bot-off'}`;
  document.getElementById('bot-engine-info').textContent = bot.botEnabled
    ? `Engine: ${bot.engineName} (${bot.engineMode}) | ${bot.symbol} | Lot ${bot.lotSize} | TP:${bot.tpPoints} / SL:${bot.slPoints}`
    : `Engine: ${bot.engineName || 'Idle'} (Paused in Admin | Lot ${bot.lotSize || 0.10})`;

  const posBody = document.getElementById('positions-tbody'); posBody.innerHTML = '';
  acc.positions.forEach(p => {
    const dec = quotes[p.symbol]?.decimals ?? 2, tr = document.createElement('tr');
    tr.innerHTML = `<td>#${p.ticket}</td><td>${p.symbol}</td><td class="${p.side === 'BUY' ? 'up' : 'down'}">${p.side}</td><td>${p.lots.toFixed(2)}</td><td>${p.openPrice.toFixed(dec)}</td><td>${p.sl > 0 ? p.sl.toFixed(dec) : '-'}</td><td>${p.tp > 0 ? p.tp.toFixed(dec) : '-'}</td><td>${p.currentPrice.toFixed(dec)}</td><td>${p.source || 'Manual'}</td><td class="${p.profit >= 0 ? 'up' : 'down'}">$${p.profit.toFixed(2)}</td><td><button class="close-btn" onclick="openMod(${p.ticket},${p.sl},${p.tp})">SL/TP</button><button class="close-btn" onclick="closePos(${p.ticket})">Close</button></td>`;
    posBody.appendChild(tr);
  });

  const pendBody = document.getElementById('pending-tbody'); pendBody.innerHTML = '';
  acc.pending.forEach(o => {
    const dec = quotes[o.symbol]?.decimals ?? 2, tr = document.createElement('tr');
    tr.innerHTML = `<td>#${o.ticket}</td><td>${o.symbol}</td><td>${o.orderType}</td><td>${o.lots.toFixed(2)}</td><td>${o.price.toFixed(dec)}</td><td>${o.sl > 0 ? o.sl.toFixed(dec) : '-'}</td><td>${o.tp > 0 ? o.tp.toFixed(dec) : '-'}</td><td><button class="close-btn" onclick="cancelPending(${o.ticket})">Cancel</button></td>`;
    pendBody.appendChild(tr);
  });

  renderHistory(acc);
  const msgs = acc.messages || [], msgList = document.getElementById('messages-list'); msgList.innerHTML = '';
  msgs.forEach(m => {
    const div = document.createElement('div'); div.className = 'msg-card';
    div.innerHTML = `<div class="msg-head"><span>${m.title}</span><span class="msg-time">${m.time.slice(11, 19)}</span></div><div>${m.body}</div>`;
    msgList.appendChild(div);
  });
  if (activeTab === 'messages') { seenMessages = msgs.length; localStorage.setItem('nexatrade_seen_msgs', String(seenMessages)); }
  const unread = Math.max(0, msgs.length - seenMessages);
  ['msg-badge', 'mob-msg-badge'].forEach(id => { const el = document.getElementById(id); el.textContent = unread; el.classList.toggle('hidden', unread === 0); });

  const jList = document.getElementById('journal-list'); jList.innerHTML = '';
  acc.journal.forEach(j => { const d = document.createElement('div'); d.textContent = `[${j.time.slice(11, 19)}] ${j.text}`; jList.appendChild(d); });
  if (prevPositionsCount !== acc.positions.length) redrawPositionLines();
}

window.closePos = ticket => ws?.send(JSON.stringify({ type: 'close_position', ticket }));
window.cancelPending = ticket => ws?.send(JSON.stringify({ type: 'cancel_pending', ticket }));
window.openMod = (ticket, sl, tp) => { modifyTicket = ticket; document.getElementById('mod-title').textContent = `Modify #${ticket}`; document.getElementById('mod-sl').value = sl || ''; document.getElementById('mod-tp').value = tp || ''; document.getElementById('modify-modal').classList.remove('hidden'); };
document.getElementById('close-mod-btn').onclick = () => document.getElementById('modify-modal').classList.add('hidden');
document.getElementById('save-mod-btn').onclick = () => { ws?.send(JSON.stringify({ type: 'modify_position', ticket: modifyTicket, sl: document.getElementById('mod-sl').value || 0, tp: document.getElementById('mod-tp').value || 0 })); document.getElementById('modify-modal').classList.add('hidden'); };
document.getElementById('close-all-btn').onclick = () => ws?.send(JSON.stringify({ type: 'close_all' }));

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/?account=${encodeURIComponent(accountId)}&mode=${encodeURIComponent(accountMode)}`);
  ws.onopen = () => { document.getElementById('status-dot').classList.add('online'); document.getElementById('status-text').textContent = 'Synced'; };
  ws.onclose = () => { document.getElementById('status-dot').classList.remove('online'); document.getElementById('status-text').textContent = 'Reconnecting...'; setTimeout(connectWS, 1500); };
  ws.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'init') { quotes = msg.quotes; renderAccount(msg.account); loadCandles(activeSymbol, timeframe); }
    else if (msg.type === 'tick') {
      quotes = msg.quotes; const bar = msg.latestBars?.[activeSymbol]?.[timeframe];
      if (bar) {
        candleSeries.update(bar);
        if (currentCandles.length && currentCandles[currentCandles.length - 1].time === bar.time) currentCandles[currentCandles.length - 1] = bar;
        else currentCandles.push(bar);
        computeIndicators();
      }
      updateQuoteLines(); renderMarketWatch(); updateOverlay(); renderAccount(msg.account);
    } else if (msg.type === 'account') { renderAccount(msg.account); redrawPositionLines(); }
    else if (msg.type === 'error') { document.getElementById('order-msg').textContent = msg.message; }
  };
}

document.getElementById('order-symbol').addEventListener('change', e => loadCandles(e.target.value, timeframe));
document.getElementById('order-type').addEventListener('change', e => {
  const isMarket = e.target.value === 'MARKET';
  document.getElementById('limit-price-wrap').classList.toggle('hidden', isMarket);
  document.getElementById('market-btns').classList.toggle('hidden', !isMarket);
  document.getElementById('btn-place-pending').classList.toggle('hidden', isMarket);
});

function sendOrder(sideOrType) {
  const payload = { type: 'place_order', symbol: document.getElementById('order-symbol').value, orderType: sideOrType, lots: document.getElementById('order-lots').value, price: document.getElementById('order-price').value, sl: document.getElementById('order-sl').value, tp: document.getElementById('order-tp').value };
  ws?.send(JSON.stringify(payload));
  document.getElementById('order-msg').textContent = `Sent ${sideOrType} ${payload.lots} ${payload.symbol}`;
}

document.getElementById('btn-sell').onclick = () => sendOrder('SELL');
document.getElementById('btn-buy').onclick = () => sendOrder('BUY');
document.getElementById('btn-place-pending').onclick = () => sendOrder(document.getElementById('order-type').value);
document.getElementById('oct-sell').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'SELL', lots: document.getElementById('oct-lots').value }));
document.getElementById('oct-buy').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'BUY', lots: document.getElementById('oct-lots').value }));
document.querySelectorAll('.tf-btn').forEach(btn => { btn.onclick = () => selectTimeframe(Number(btn.dataset.tf)); });
document.querySelectorAll('[data-hfilter]').forEach(btn => {
  btn.onclick = () => { document.querySelectorAll('[data-hfilter]').forEach(b => b.classList.remove('active')); btn.classList.add('active'); historyFilter = btn.dataset.hfilter; if (currentAccount) renderHistory(currentAccount); };
});
document.querySelectorAll('.tb-tab').forEach(tab => {
  tab.onclick = () => {
    activeTab = tab.dataset.tb;
    document.querySelectorAll('.tb-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tb-pane').forEach(p => p.classList.remove('active'));
    tab.classList.add('active'); document.getElementById(`pane-${activeTab}`).classList.add('active');
    if (activeTab === 'messages' && currentAccount) { seenMessages = currentAccount.messages.length; localStorage.setItem('nexatrade_seen_msgs', String(seenMessages)); renderAccount(currentAccount); }
  };
});

function switchMobileTab(tab) {
  document.querySelectorAll('.mnav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('[data-mobile-view]').forEach(el => el.classList.remove('active-mobile'));
  if (tab === 'quotes') document.querySelector('[data-mobile-view="quotes"]').classList.add('active-mobile');
  if (tab === 'chart') document.querySelector('[data-mobile-view="chart"]').classList.add('active-mobile');
  if (tab === 'trade') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="positions"]').click(); }
  if (tab === 'history') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="history"]').click(); }
  if (tab === 'messages') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="messages"]').click(); }
  if (tab === 'ticket') document.querySelector('[data-mobile-view="trade-ticket"]').classList.add('active-mobile');
}
document.querySelectorAll('.mnav-btn').forEach(btn => { btn.onclick = () => switchMobileTab(btn.dataset.tab); });
document.getElementById('mobile-new-order-btn').onclick = () => switchMobileTab('ticket');

const modal = document.getElementById('account-modal');
function updateModalModeUI() {
  document.getElementById('mode-demo-btn').classList.toggle('active', modalSelectedMode === 'DEMO');
  document.getElementById('mode-real-btn').classList.toggle('active', modalSelectedMode === 'REAL');
  document.getElementById('reset-account-btn').classList.toggle('hidden', modalSelectedMode === 'REAL');
  document.getElementById('mode-hint').textContent = modalSelectedMode === 'DEMO'
    ? 'Demo trades use simulated funds and sync live across all devices.'
    : 'Real mode routes via brokers/realBroker.js to an external licensed trading platform.';
}
document.getElementById('account-badge').onclick = () => { modalSelectedMode = accountMode; document.getElementById('account-id-input').value = accountId; updateModalModeUI(); modal.classList.remove('hidden'); };
document.getElementById('mode-demo-btn').onclick = () => { modalSelectedMode = 'DEMO'; if (document.getElementById('account-id-input').value.startsWith('REAL')) document.getElementById('account-id-input').value = 'DEMO-1001'; updateModalModeUI(); };
document.getElementById('mode-real-btn').onclick = () => { modalSelectedMode = 'REAL'; if (document.getElementById('account-id-input').value.startsWith('DEMO')) document.getElementById('account-id-input').value = 'REAL-1001'; updateModalModeUI(); };
document.getElementById('close-modal-btn').onclick = () => modal.classList.add('hidden');
document.getElementById('switch-account-btn').onclick = () => {
  const val = document.getElementById('account-id-input').value.trim().toUpperCase();
  if (val) { accountId = val; accountMode = modalSelectedMode; localStorage.setItem('nexatrade_account', accountId); localStorage.setItem('nexatrade_mode', accountMode); ws?.send(JSON.stringify({ type: 'switch_account', accountId, mode: accountMode })); modal.classList.add('hidden'); }
};
document.getElementById('reset-account-btn').onclick = () => { ws?.send(JSON.stringify({ type: 'reset_account' })); modal.classList.add('hidden'); };

connectWS();