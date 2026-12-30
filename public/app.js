let accountMode = localStorage.getItem('nexatrade_mode') || 'DEMO';
let accountId = localStorage.getItem('nexatrade_account') || 'DEMO-1001';
let modalSelectedMode = accountMode;
let activeSymbol = 'EURUSD';
let timeframe = 60;
let quotes = {};
let prevBids = {};
let currentAccount = null;
let ws = null;
let deferredPrompt = null;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; });

document.getElementById('install-btn').addEventListener('click', async () => {
  if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; }
  else alert('To install:\n• iPhone/iPad: Tap Share → "Add to Home Screen"\n• Android/Windows/Mac: Browser menu → "Install app"');
});

const chart = LightweightCharts.createChart(document.getElementById('chart'), {
  autoSize: true,
  layout: { background: { color: '#0d1117' }, textColor: '#8b949e' },
  grid: { vertLines: { color: '#1b2028' }, horzLines: { color: '#1b2028' } },
  crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#262c36' },
  rightPriceScale: { borderColor: '#262c36' },
});

const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
  upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350',
});

let bidLine = null;
let askLine = null;
let orderPriceLines = [];

function updateQuoteLines() {
  const q = quotes[activeSymbol];
  if (!q) return;
  if (!bidLine) {
    bidLine = candleSeries.createPriceLine({ price: q.bid, color: '#8b949e', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: 'Bid' });
    askLine = candleSeries.createPriceLine({ price: q.ask, color: '#f85149', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: true, title: 'Ask' });
  } else {
    bidLine.applyOptions({ price: q.bid });
    askLine.applyOptions({ price: q.ask });
  }
}

function redrawPositionLines() {
  orderPriceLines.forEach(line => candleSeries.removePriceLine(line));
  orderPriceLines = [];
  if (!currentAccount) return;
  currentAccount.positions.filter(p => p.symbol === activeSymbol).forEach(p => {
    orderPriceLines.push(candleSeries.createPriceLine({
      price: p.openPrice, color: p.side === 'BUY' ? '#2ea043' : '#f85149',
      lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Solid, axisLabelVisible: true, title: `#${p.ticket} ${p.side} ${p.lots}`,
    }));
    if (p.sl > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.sl, color: '#da3633', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: `SL #${p.ticket}` }));
    if (p.tp > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.tp, color: '#3fb950', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: `TP #${p.ticket}` }));
  });
}

async function loadCandles(symbol, tf) {
  activeSymbol = symbol;
  timeframe = tf;
  document.getElementById('order-symbol').value = symbol;
  const res = await fetch(`/api/candles?symbol=${symbol}&tf=${tf}`);
  const data = await res.json();
  const dec = quotes[symbol]?.decimals ?? 5;
  candleSeries.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: Number((1 / Math.pow(10, dec)).toFixed(dec)) } });
  candleSeries.setData(data.candles);
  chart.timeScale().fitContent();
  updateQuoteLines();
  redrawPositionLines();
  renderMarketWatch();
  updateOverlay();
}

function renderMarketWatch() {
  const list = document.getElementById('market-list');
  list.innerHTML = '';
  Object.entries(quotes).forEach(([sym, q]) => {
    const prev = prevBids[sym] ?? q.bid;
    const cls = q.bid > prev ? 'up' : (q.bid < prev ? 'down' : '');
    prevBids[sym] = q.bid;
    const row = document.createElement('div');
    row.className = `mw-row ${sym === activeSymbol ? 'active' : ''}`;
    row.onclick = () => { loadCandles(sym, timeframe); if (window.innerWidth <= 860) switchMobileTab('chart'); };
    row.innerHTML = `<span class="sym">${sym}</span><span class="${cls}">${q.bid.toFixed(q.decimals)}</span><span class="${cls}">${q.ask.toFixed(q.decimals)}</span><span>${q.spreadPts}</span>`;
    list.appendChild(row);
  });

  const activeSym = document.getElementById('order-symbol').value;
  if (quotes[activeSym]) {
    document.getElementById('btn-sell-price').textContent = quotes[activeSym].bid.toFixed(quotes[activeSym].decimals);
    document.getElementById('btn-buy-price').textContent = quotes[activeSym].ask.toFixed(quotes[activeSym].decimals);
  }
  if (quotes[activeSymbol]) {
    document.getElementById('mq-sell-px').textContent = quotes[activeSymbol].bid.toFixed(quotes[activeSymbol].decimals);
    document.getElementById('mq-buy-px').textContent = quotes[activeSymbol].ask.toFixed(quotes[activeSymbol].decimals);
  }
}

function updateOverlay() {
  const q = quotes[activeSymbol];
  if (!q) return;
  const tfLabel = document.querySelector('.tf-btn.active')?.textContent || 'M1';
  document.getElementById('chart-overlay').textContent = `${activeSymbol} • ${tfLabel} | Bid: ${q.bid.toFixed(q.decimals)} | Ask: ${q.ask.toFixed(q.decimals)}`;
}

function renderAccount(acc) {
  const prevPositionsCount = currentAccount ? currentAccount.positions.length : -1;
  currentAccount = acc;
  const badge = document.getElementById('account-badge');
  badge.textContent = `${acc.mode} • ${acc.id}`;
  badge.classList.toggle('demo-pill', acc.mode === 'DEMO');
  badge.classList.toggle('real-pill', acc.mode === 'REAL');
  document.getElementById('real-banner').classList.toggle('hidden', !(acc.mode === 'REAL' && !acc.connected));

  document.getElementById('acc-balance').textContent = `$${acc.balance.toFixed(2)}`;
  document.getElementById('acc-equity').textContent = `$${acc.equity.toFixed(2)}`;
  document.getElementById('acc-margin').textContent = `$${acc.margin.toFixed(2)}`;
  document.getElementById('acc-free').textContent = `$${acc.freeMargin.toFixed(2)}`;
  document.getElementById('acc-level').textContent = `${acc.marginLevel.toFixed(2)}%`;

  const posBody = document.getElementById('positions-tbody');
  posBody.innerHTML = '';
  acc.positions.forEach(p => {
    const dec = quotes[p.symbol]?.decimals ?? 5;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>#${p.ticket}</td><td>${p.symbol}</td><td class="${p.side === 'BUY' ? 'up' : 'down'}">${p.side}</td><td>${p.lots.toFixed(2)}</td><td>${p.openPrice.toFixed(dec)}</td><td>${p.sl > 0 ? p.sl.toFixed(dec) : '-'}</td><td>${p.tp > 0 ? p.tp.toFixed(dec) : '-'}</td><td>${p.currentPrice.toFixed(dec)}</td><td class="${p.profit >= 0 ? 'up' : 'down'}">$${p.profit.toFixed(2)}</td><td><button class="close-btn" onclick="closePos(${p.ticket})">Close</button></td>`;
    posBody.appendChild(tr);
  });

  const pendBody = document.getElementById('pending-tbody');
  pendBody.innerHTML = '';
  acc.pending.forEach(o => {
    const dec = quotes[o.symbol]?.decimals ?? 5;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>#${o.ticket}</td><td>${o.symbol}</td><td>${o.orderType}</td><td>${o.lots.toFixed(2)}</td><td>${o.price.toFixed(dec)}</td><td>${o.sl > 0 ? o.sl.toFixed(dec) : '-'}</td><td>${o.tp > 0 ? o.tp.toFixed(dec) : '-'}</td><td><button class="close-btn" onclick="cancelPending(${o.ticket})">Cancel</button></td>`;
    pendBody.appendChild(tr);
  });

  const histBody = document.getElementById('history-tbody');
  histBody.innerHTML = '';
  acc.history.forEach(h => {
    const dec = quotes[h.symbol]?.decimals ?? 5;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>#${h.ticket}</td><td>${h.symbol}</td><td class="${h.side === 'BUY' ? 'up' : 'down'}">${h.side}</td><td>${h.lots.toFixed(2)}</td><td>${h.openPrice.toFixed(dec)}</td><td>${h.closePrice.toFixed(dec)}</td><td>${h.reason}</td><td class="${h.profit >= 0 ? 'up' : 'down'}">$${h.profit.toFixed(2)}</td>`;
    histBody.appendChild(tr);
  });

  const jList = document.getElementById('journal-list');
  jList.innerHTML = '';
  acc.journal.forEach(j => {
    const div = document.createElement('div');
    div.textContent = `[${j.time.slice(11, 19)}] ${j.text}`;
    jList.appendChild(div);
  });
  if (prevPositionsCount !== acc.positions.length) redrawPositionLines();
}

window.closePos = ticket => ws?.send(JSON.stringify({ type: 'close_position', ticket }));
window.cancelPending = ticket => ws?.send(JSON.stringify({ type: 'cancel_pending', ticket }));

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/?account=${encodeURIComponent(accountId)}&mode=${encodeURIComponent(accountMode)}`);
  ws.onopen = () => { document.getElementById('status-dot').classList.add('online'); document.getElementById('status-text').textContent = 'Synced'; };
  ws.onclose = () => { document.getElementById('status-dot').classList.remove('online'); document.getElementById('status-text').textContent = 'Reconnecting...'; setTimeout(connectWS, 1500); };
  ws.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'init') { quotes = msg.quotes; renderAccount(msg.account); loadCandles(activeSymbol, timeframe); }
    else if (msg.type === 'tick') {
      quotes = msg.quotes;
      const bar = msg.latestBars?.[activeSymbol]?.[timeframe];
      if (bar) candleSeries.update(bar);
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
  const payload = {
    type: 'place_order',
    symbol: document.getElementById('order-symbol').value,
    orderType: sideOrType,
    lots: document.getElementById('order-lots').value,
    price: document.getElementById('order-price').value,
    sl: document.getElementById('order-sl').value,
    tp: document.getElementById('order-tp').value,
  };
  ws?.send(JSON.stringify(payload));
  document.getElementById('order-msg').textContent = `Sent ${sideOrType} ${payload.lots} ${payload.symbol}`;
}

document.getElementById('btn-sell').onclick = () => sendOrder('SELL');
document.getElementById('btn-buy').onclick = () => sendOrder('BUY');
document.getElementById('btn-place-pending').onclick = () => sendOrder(document.getElementById('order-type').value);
document.getElementById('mq-sell-btn').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'SELL', lots: document.getElementById('mq-lots').value }));
document.getElementById('mq-buy-btn').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'BUY', lots: document.getElementById('mq-lots').value }));

document.querySelectorAll('.tf-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.tf-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    loadCandles(activeSymbol, Number(btn.dataset.tf));
  };
});

document.querySelectorAll('.tb-tab').forEach(tab => {
  tab.onclick = () => {
    document.querySelectorAll('.tb-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tb-pane').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`pane-${tab.dataset.tb}`).classList.add('active');
  };
});

function switchMobileTab(tab) {
  document.querySelectorAll('.mnav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('[data-mobile-view]').forEach(el => el.classList.remove('active-mobile'));
  if (tab === 'quotes') document.querySelector('[data-mobile-view="quotes"]').classList.add('active-mobile');
  if (tab === 'chart') document.querySelector('[data-mobile-view="chart"]').classList.add('active-mobile');
  if (tab === 'trade') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="positions"]').click(); }
  if (tab === 'history') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="history"]').click(); }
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
    ? 'Demo trades use simulated funds and sync live across all devices using the same Account ID.'
    : 'Real mode connects through brokers/realBroker.js to an external licensed trading platform once configured.';
}

document.getElementById('account-badge').onclick = () => {
  modalSelectedMode = accountMode;
  document.getElementById('account-id-input').value = accountId;
  updateModalModeUI();
  modal.classList.remove('hidden');
};
document.getElementById('mode-demo-btn').onclick = () => {
  modalSelectedMode = 'DEMO';
  if (document.getElementById('account-id-input').value.startsWith('REAL')) document.getElementById('account-id-input').value = 'DEMO-1001';
  updateModalModeUI();
};
document.getElementById('mode-real-btn').onclick = () => {
  modalSelectedMode = 'REAL';
  if (document.getElementById('account-id-input').value.startsWith('DEMO')) document.getElementById('account-id-input').value = 'REAL-1001';
  updateModalModeUI();
};
document.getElementById('close-modal-btn').onclick = () => modal.classList.add('hidden');
document.getElementById('switch-account-btn').onclick = () => {
  const val = document.getElementById('account-id-input').value.trim().toUpperCase();
  if (val) {
    accountId = val; accountMode = modalSelectedMode;
    localStorage.setItem('nexatrade_account', accountId);
    localStorage.setItem('nexatrade_mode', accountMode);
    ws?.send(JSON.stringify({ type: 'switch_account', accountId, mode: accountMode }));
    modal.classList.add('hidden');
  }
};
document.getElementById('reset-account-btn').onclick = () => {
  ws?.send(JSON.stringify({ type: 'reset_account' }));
  modal.classList.add('hidden');
};

connectWS();
