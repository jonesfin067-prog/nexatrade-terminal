let accountMode = localStorage.getItem('nexatrade_mode') || 'DEMO';
let accountId = localStorage.getItem('nexatrade_account') || 'DEMO-1001';
let modalSelectedMode = accountMode;
let activeSymbol = 'XAUUSDT';
let timeframe = 60;
let quotes = {}, prevBids = {}, currentAccount = null, currentCandles = [], ws = null, deferredPrompt = null;
let advancedQuotes = false, historyFilter = 'today', histSubTab = 'positions', histOnlySymbol = false, histSortAsc = false, cashflowKind = 'DEPOSIT';
let seenMessages = Number(localStorage.getItem('nexatrade_seen_msgs') || '0');
let activeMobileTab = 'chart', activeDesktopTab = 'positions', crosshairOn = true, modifyTicket = null;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; });

function triggerInstall() {
  if (deferredPrompt) { deferredPrompt.prompt(); deferredPrompt = null; }
  else alert('Install App:\n- iPhone/iPad: Share -> Add to Home Screen\n- Android/PC: Browser Menu -> Install app');
}
document.getElementById('install-btn').onclick = triggerInstall;
document.getElementById('drawer-install-btn').onclick = () => { closeDrawer(); triggerInstall(); };
document.getElementById('drawer-about-btn').onclick = () => { closeDrawer(); alert('NexaTrade Terminal v2.0\nCross-device trading terminal.'); };

const drawer = document.getElementById('menu-drawer'), backdrop = document.getElementById('drawer-backdrop');
function openDrawer() { drawer.classList.add('open'); backdrop.classList.remove('hidden'); }
function closeDrawer() { drawer.classList.remove('open'); backdrop.classList.add('hidden'); }
document.getElementById('open-drawer-btn').onclick = openDrawer;
backdrop.onclick = closeDrawer;

document.querySelectorAll('[data-dnav]').forEach(btn => {
  btn.onclick = () => {
    closeDrawer();
    const target = btn.dataset.dnav;
    if (window.innerWidth <= 860) {
      if (target === 'journal') { switchMobileTab('trade'); document.querySelector('.tb-tab[data-tb="journal"]').click(); }
      else switchMobileTab(target);
    } else {
      document.querySelector(`.tb-tab[data-tb="${target === 'trade' ? 'positions' : target}"]`)?.click();
    }
  };
});
document.getElementById('drawer-ind-btn').onclick = () => { closeDrawer(); document.getElementById('ind-modal').classList.remove('hidden'); };

const bsBackdrop = document.getElementById('balance-sheet-backdrop');
document.getElementById('trade-card-btn').onclick = () => bsBackdrop.classList.remove('hidden');
bsBackdrop.onclick = () => bsBackdrop.classList.add('hidden');

window.openCashflow = kind => {
  bsBackdrop.classList.add('hidden');
  cashflowKind = kind;
  if (currentAccount?.mode === 'REAL') {
    alert('REAL mode uses your connected external trading platform for deposits and withdrawals.');
    return;
  }
  document.getElementById('cf-title').textContent = kind === 'DEPOSIT' ? 'Demo Deposit' : 'Demo Withdrawal';
  document.getElementById('cashflow-modal').classList.remove('hidden');
};
document.getElementById('cf-confirm-btn').onclick = () => {
  const amount = Number(document.getElementById('cf-amount').value);
  if (amount > 0) ws?.send(JSON.stringify({ type: 'demo_cashflow', kind: cashflowKind, amount }));
  document.getElementById('cashflow-modal').classList.add('hidden');
};

const accountsPage = document.getElementById('accounts-page');
function openAccountModal() {
  modalSelectedMode = accountMode;
  document.getElementById('account-id-input').value = accountId;
  updateModalModeUI();
  accountsPage.classList.remove('hidden');
}
document.getElementById('acc-page-back').onclick = () => accountsPage.classList.add('hidden');
document.getElementById('account-badge').onclick = openAccountModal;
document.getElementById('drawer-manage-btn').onclick = () => { closeDrawer(); openAccountModal(); };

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
  const lbl = RADIAL_TFS.find(t => t.tf === timeframe)?.label || 'M1';
  document.getElementById('chart-tf-pill').textContent = lbl;
  document.getElementById('csh-tf').textContent = lbl;
  document.querySelectorAll('.rw-tf').forEach(b => b.classList.toggle('active', Number(b.dataset.tf) === timeframe));
}
function selectTimeframe(tf) { timeframe = tf; syncTimeframeButtons(); loadCandles(activeSymbol, tf); }

function fmtChartDate(t) {
  const d = new Date(t * 1000);
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
  return `${d.getDate()} ${mon} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const chart = LightweightCharts.createChart(document.getElementById('chart'), {
  autoSize: true,
  layout: { background: { color: '#ffffff' }, textColor: '#374151' },
  grid: {
    vertLines: { color: '#e5e7eb', style: LightweightCharts.LineStyle.Dashed },
    horzLines: { color: '#e5e7eb', style: LightweightCharts.LineStyle.Dashed },
  },
  crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
  localization: { timeFormatter: fmtChartDate },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#e5e7eb', tickMarkFormatter: fmtChartDate },
  rightPriceScale: { borderColor: '#e5e7eb' },
});
const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
  upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350',
});
const ema20Series = chart.addSeries(LightweightCharts.LineSeries, { color: '#1a73e8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const sma50Series = chart.addSeries(LightweightCharts.LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const bbUpSeries = chart.addSeries(LightweightCharts.LineSeries, { color: '#9333ea', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const bbLowSeries = chart.addSeries(LightweightCharts.LineSeries, { color: '#9333ea', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });

const chartEl = document.getElementById('chart');
let tapStart = null;
chartEl.addEventListener('pointerdown', e => { tapStart = { x: e.clientX, y: e.clientY, t: Date.now() }; });
chartEl.addEventListener('pointerup', e => {
  if (!tapStart) return;
  const dist = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y), dur = Date.now() - tapStart.t;
  tapStart = null;
  if (dist < 8 && dur < 320) { syncTimeframeButtons(); document.getElementById('radial-wheel').classList.remove('hidden'); }
});
document.getElementById('chart-wheel-btn').onclick = () => { syncTimeframeButtons(); document.getElementById('radial-wheel').classList.toggle('hidden'); };
document.getElementById('chart-tf-pill').onclick = () => { syncTimeframeButtons(); document.getElementById('radial-wheel').classList.toggle('hidden'); };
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

let bidLine = null, orderPriceLines = [];
function updateQuoteLines() {
  const q = quotes[activeSymbol]; if (!q) return;
  if (!bidLine) {
    bidLine = candleSeries.createPriceLine({ price: q.bid, color: '#4b5563', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Solid, axisLabelVisible: true, title: '' });
  } else { bidLine.applyOptions({ price: q.bid }); }
}

function redrawPositionLines() {
  orderPriceLines.forEach(line => candleSeries.removePriceLine(line)); orderPriceLines = [];
  if (!currentAccount) return;
  currentAccount.positions.filter(p => p.symbol === activeSymbol).forEach(p => {
    orderPriceLines.push(candleSeries.createPriceLine({ price: p.openPrice, color: p.side === 'BUY' ? '#1a73e8' : '#dc2626', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: true, title: `${p.side.toLowerCase()} ${p.lots}` }));
    if (p.sl > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.sl, color: '#dc2626', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: true, title: 'sl' }));
    if (p.tp > 0) orderPriceLines.push(candleSeries.createPriceLine({ price: p.tp, color: '#16a34a', lineWidth: 1, lineStyle: LightweightCharts.LineStyle.Dotted, axisLabelVisible: true, title: 'tp' }));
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

function formatPipette(val, dec) {
  const s = val.toFixed(dec);
  if (dec >= 3) {
    const main = s.slice(0, -3), pip = s.slice(-3, -1), sup = s.slice(-1);
    return `${main}<span class="pip">${pip}</span><sup>${sup}</sup>`;
  }
  const parts = s.split('.');
  return `${parts[0]}.<span class="pip">${parts[1]}</span>`;
}

document.getElementById('quotes-mode-btn').onclick = () => {
  advancedQuotes = !advancedQuotes;
  document.getElementById('quotes-mode-btn').textContent = advancedQuotes ? 'Simple' : 'Advanced';
  renderMarketWatch();
};

function renderMarketWatch() {
  const sel = document.getElementById('order-symbol');
  if (!sel.options.length && Object.keys(quotes).length) { sel.innerHTML = Object.keys(quotes).map(s => `<option value="${s}">${s}</option>`).join(''); sel.value = activeSymbol; }
  const nowStr = new Date().toTimeString().slice(0, 8);
  const list = document.getElementById('market-list'); list.innerHTML = '';
  Object.entries(quotes).forEach(([sym, q]) => {
    const prev = prevBids[sym] ?? q.bid, cls = q.bid >= prev ? 'up' : 'down';
    prevBids[sym] = q.bid;
    const row = document.createElement('div'); row.className = `quote-row ${sym === activeSymbol ? 'active' : ''}`;
    row.onclick = () => { loadCandles(sym, timeframe); if (window.innerWidth <= 860) switchMobileTab('chart'); };
    row.innerHTML = `
      <div>
        <div class="qr-sym">${sym}</div>
        <div class="qr-meta"><span>${nowStr}</span><span>&harr; ${q.spreadPts}</span></div>
      </div>
      <div class="qr-right">
        <div class="qr-prices">
          <span class="qr-px ${cls}">${formatPipette(q.bid, q.decimals)}</span>
          <span class="qr-px ${cls}">${formatPipette(q.ask, q.decimals)}</span>
        </div>
        <div class="qr-hl">L: ${q.low.toFixed(q.decimals)} &nbsp; H: ${q.high.toFixed(q.decimals)}</div>
      </div>`;
    list.appendChild(row);
  });
  const orderSym = sel.value || activeSymbol;
  if (quotes[orderSym]) { document.getElementById('btn-sell-price').textContent = quotes[orderSym].bid.toFixed(quotes[orderSym].decimals); document.getElementById('btn-buy-price').textContent = quotes[orderSym].ask.toFixed(quotes[orderSym].decimals); }
  if (quotes[activeSymbol]) { document.getElementById('oct-sell-px').textContent = quotes[activeSymbol].bid.toFixed(quotes[activeSymbol].decimals); document.getElementById('oct-buy-px').textContent = quotes[activeSymbol].ask.toFixed(quotes[activeSymbol].decimals); }
}

function updateOverlay() {
  const q = quotes[activeSymbol];
  document.getElementById('csh-sym').textContent = activeSymbol;
  document.getElementById('csh-tf').textContent = RADIAL_TFS.find(t => t.tf === timeframe)?.label || 'M1';
  if (q) document.getElementById('csh-desc').textContent = q.desc || '';
}

function formatMoney(n) {
  return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,/g, ' ');
}

function renderHistory(acc) {
  const now = Date.now();
  let filtered = acc.history.filter(h => {
    const t = new Date(h.closeTime).getTime();
    if (histOnlySymbol && h.symbol !== activeSymbol) return false;
    if (historyFilter === 'today') return now - t <= 86400000;
    if (historyFilter === 'week') return now - t <= 7 * 86400000;
    if (historyFilter === 'month') return now - t <= 30 * 86400000;
    if (historyFilter === '3months') return now - t <= 90 * 86400000;
    return true;
  });
  if (histSortAsc) filtered = [...filtered].reverse();

  const histList = document.getElementById('history-list'), emptyEl = document.getElementById('history-empty'), sumCard = document.getElementById('hist-summary-card');
  histList.innerHTML = '';

  const rows = histSubTab === 'orders' ? acc.pending : filtered;
  if (!rows.length) {
    emptyEl.classList.remove('hidden');
    sumCard.classList.add('hidden');
    return;
  }
  emptyEl.classList.add('hidden');
  sumCard.classList.remove('hidden');

  let net = 0;
  rows.forEach(h => {
    const dec = quotes[h.symbol]?.decimals ?? 2;
    if (histSubTab === 'orders') {
      const div = document.createElement('div'); div.className = 'pos-row';
      div.innerHTML = `<div class="pos-top"><div><span class="pos-sym">${h.symbol}</span><span class="pos-side-buy">${h.orderType.toLowerCase()} ${h.lots.toFixed(2)}</span></div><div>@ ${h.price.toFixed(dec)}</div></div>`;
      histList.appendChild(div);
    } else {
      net += h.profit;
      const div = document.createElement('div'); div.className = 'pos-row';
      div.innerHTML = `
        <div class="pos-top">
          <div><span class="pos-sym">${h.symbol},</span><span class="${h.side === 'BUY' ? 'pos-side-buy' : 'pos-side-sell'}">${h.side.toLowerCase()} ${h.lots.toFixed(2)}</span></div>
          <div style="font-size:11px;color:#6b7280;">${h.closeTime.slice(0, 19).replace('T', ' ').replace(/-/g, '.')}</div>
        </div>
        <div class="pos-sub">
          <span>${h.openPrice.toFixed(dec)} &rarr; ${h.closePrice.toFixed(dec)}</span>
          <span class="pos-pnl ${h.profit >= 0 ? 'profit-pos' : 'profit-neg'}">${h.profit.toFixed(2)}</span>
        </div>`;
      histList.appendChild(div);
    }
  });

  const netEl = document.getElementById('hist-net');
  netEl.textContent = formatMoney(net);
  netEl.className = `l-val ${net >= 0 ? 'profit-pos' : 'profit-neg'}`;
  document.getElementById('hist-deposit').textContent = formatMoney(acc.deposits);
  document.getElementById('hist-withdraw').textContent = formatMoney(-(acc.withdrawals || 0));
  document.getElementById('hist-wd-row').classList.toggle('hidden', !(acc.withdrawals > 0));
  document.getElementById('hist-balance').textContent = formatMoney(acc.balance);
}

function renderAccount(acc) {
  const prevPositionsCount = currentAccount ? currentAccount.positions.length : -1;
  currentAccount = acc;
  const prof = acc.profile || {};

  document.getElementById('drawer-acc-name').textContent = prof.name || (acc.mode === 'DEMO' ? 'Demo Trader' : 'Real Account');
  document.getElementById('drawer-acc-sub').textContent = `${acc.id} - ${prof.server || 'NexaTrade'}`;
  document.getElementById('acc-hero-name').textContent = prof.name || 'Demo Trader';
  document.getElementById('acc-hero-sub').textContent = `${acc.id} - ${prof.server || 'NexaTrade'}`;
  document.getElementById('acc-hero-bal').textContent = `${formatMoney(acc.balance)} USD`;
  document.getElementById('acc-demo-ribbon').classList.toggle('hidden', acc.mode !== 'DEMO');
  document.getElementById('kv-name').textContent = prof.name || 'Demo Trader';
  document.getElementById('kv-email').textContent = prof.email || 'trader@nexatrade.app';
  document.getElementById('kv-phone').textContent = prof.phone || '+254700000000';
  document.getElementById('kv-login').textContent = acc.id;
  document.getElementById('kv-server').textContent = prof.server || 'NexaTrade-Demo';

  const badge = document.getElementById('account-badge');
  badge.textContent = `${acc.mode} | ${acc.id}`;
  badge.classList.toggle('demo-pill', acc.mode === 'DEMO'); badge.classList.toggle('real-pill', acc.mode === 'REAL');
  document.getElementById('real-banner').classList.toggle('hidden', !(acc.mode === 'REAL' && !acc.connected));

  document.getElementById('acc-balance').textContent = formatMoney(acc.balance);
  document.getElementById('acc-equity').textContent = formatMoney(acc.equity);
  document.getElementById('acc-margin').textContent = formatMoney(acc.margin);
  document.getElementById('acc-free').textContent = formatMoney(acc.freeMargin);
  document.getElementById('acc-level').textContent = acc.marginLevel.toFixed(2);
  document.getElementById('row-margin').classList.toggle('hidden', acc.margin <= 0);
  document.getElementById('row-level').classList.toggle('hidden', acc.margin <= 0);

  if (window.innerWidth <= 860 && activeMobileTab === 'trade') {
    const titleEl = document.getElementById('top-title');
    if (acc.positions.length > 0) {
      titleEl.textContent = `${acc.floatingPnl.toFixed(2)} USD`;
      titleEl.style.color = acc.floatingPnl >= 0 ? '#1a73e8' : '#dc2626';
    } else {
      titleEl.textContent = 'Trade';
      titleEl.style.color = '#111827';
    }
  }

  document.getElementById('positions-section-title').classList.toggle('hidden', acc.positions.length === 0);
  document.getElementById('pending-section-title').classList.toggle('hidden', acc.pending.length === 0);

  const posList = document.getElementById('positions-list'); posList.innerHTML = '';
  acc.positions.forEach(p => {
    const dec = quotes[p.symbol]?.decimals ?? 2;
    const div = document.createElement('div'); div.className = 'pos-row';
    div.innerHTML = `
      <div class="pos-top">
        <div><span class="pos-sym">${p.symbol},</span><span class="${p.side === 'BUY' ? 'pos-side-buy' : 'pos-side-sell'}">${p.side.toLowerCase()} ${p.lots.toFixed(2)}</span></div>
        <div class="pos-pnl ${p.profit >= 0 ? 'profit-pos' : 'profit-neg'}">${p.profit.toFixed(2)}</div>
      </div>
      <div class="pos-sub">
        <span>${p.openPrice.toFixed(dec)} &rarr; ${p.currentPrice.toFixed(dec)}</span>
        <span class="pos-actions">
          <button class="mini-btn" onclick="openMod(${p.ticket},${p.sl},${p.tp})">Modify</button>
          <button class="mini-btn danger-btn" onclick="closePos(${p.ticket})">Close</button>
        </span>
      </div>`;
    posList.appendChild(div);
  });

  const renderPend = el => {
    el.innerHTML = '';
    acc.pending.forEach(o => {
      const dec = quotes[o.symbol]?.decimals ?? 2;
      const div = document.createElement('div'); div.className = 'pos-row';
      div.innerHTML = `
        <div class="pos-top">
          <div><span class="pos-sym">${o.symbol},</span><span class="pos-side-buy">${o.orderType.toLowerCase().replace('_',' ')} ${o.lots.toFixed(2)}</span></div>
          <div>placed</div>
        </div>
        <div class="pos-sub">
          <span>at ${o.price.toFixed(dec)}</span>
          <button class="mini-btn danger-btn" onclick="cancelPending(${o.ticket})">Delete</button>
        </div>`;
      el.appendChild(div);
    });
  };
  renderPend(document.getElementById('pending-list'));
  renderPend(document.getElementById('inline-pending-list'));

  renderHistory(acc);
  const msgs = acc.messages || [], msgList = document.getElementById('messages-list'); msgList.innerHTML = '';
  msgs.forEach(m => {
    const div = document.createElement('div'); div.className = 'msg-card';
    div.innerHTML = `<div class="msg-head"><span>${m.title}</span><span class="msg-time">${m.time.slice(11, 19)}</span></div><div>${m.body}</div>`;
    msgList.appendChild(div);
  });

  if (activeMobileTab === 'messages' || activeDesktopTab === 'messages') {
    seenMessages = msgs.length; localStorage.setItem('nexatrade_seen_msgs', String(seenMessages));
  }
  const unread = Math.max(0, msgs.length - seenMessages);
  ['msg-badge', 'mob-msg-badge', 'drawer-msg-badge'].forEach(id => {
    const el = document.getElementById(id); el.textContent = unread; el.classList.toggle('hidden', unread === 0);
  });

  const jList = document.getElementById('journal-list'); jList.innerHTML = '';
  acc.journal.forEach(j => { const d = document.createElement('div'); d.textContent = `[${j.time.slice(11, 19)}] ${j.text}`; jList.appendChild(d); });
  if (prevPositionsCount !== acc.positions.length) redrawPositionLines();
}

window.closePos = ticket => ws?.send(JSON.stringify({ type: 'close_position', ticket }));
window.cancelPending = ticket => ws?.send(JSON.stringify({ type: 'cancel_pending', ticket }));
window.openMod = (ticket, sl, tp) => { modifyTicket = ticket; document.getElementById('mod-title').textContent = `Modify #${ticket}`; document.getElementById('mod-sl').value = sl || ''; document.getElementById('mod-tp').value = tp || ''; document.getElementById('modify-modal').classList.remove('hidden'); };
document.getElementById('close-mod-btn').onclick = () => document.getElementById('modify-modal').classList.add('hidden');
document.getElementById('save-mod-btn').onclick = () => { ws?.send(JSON.stringify({ type: 'modify_position', ticket: modifyTicket, sl: document.getElementById('mod-sl').value || 0, tp: document.getElementById('mod-tp').value || 0 })); document.getElementById('modify-modal').classList.add('hidden'); };

function updateCalDates() {
  const fmt = d => `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
  const now = new Date(), w = new Date(now - 7 * 86400000), m = new Date(now - 30 * 86400000), m3 = new Date(now - 90 * 86400000);
  document.getElementById('cal-today-sub').textContent = fmt(now);
  document.getElementById('cal-week-sub').textContent = `${fmt(w)} - ${fmt(now)}`;
  document.getElementById('cal-month-sub').textContent = `${fmt(m)} - ${fmt(now)}`;
  document.getElementById('cal-3m-sub').textContent = `${fmt(m3)} - ${fmt(now)}`;
}
updateCalDates();

const calMenu = document.getElementById('hist-cal-menu');
document.getElementById('hist-cal-btn').onclick = e => { e.stopPropagation(); calMenu.classList.toggle('hidden'); };
document.addEventListener('click', e => { if (!calMenu.contains(e.target) && e.target.id !== 'hist-cal-btn') calMenu.classList.add('hidden'); });
document.querySelectorAll('.cal-item').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.cal-item').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    historyFilter = btn.dataset.hf;
    calMenu.classList.add('hidden');
    if (currentAccount) renderHistory(currentAccount);
  };
});

document.getElementById('hist-sym-btn').onclick = () => {
  histOnlySymbol = !histOnlySymbol;
  document.getElementById('top-subtitle').textContent = histOnlySymbol ? activeSymbol : 'All symbols';
  if (currentAccount) renderHistory(currentAccount);
};
document.getElementById('hist-sort-btn').onclick = () => {
  histSortAsc = !histSortAsc;
  if (currentAccount) renderHistory(currentAccount);
};

document.querySelectorAll('.hsub-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.hsub-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active'); histSubTab = btn.dataset.hsub;
    if (currentAccount) renderHistory(currentAccount);
  };
});

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/?account=${encodeURIComponent(accountId)}&mode=${encodeURIComponent(accountMode)}`);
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
  ws.onclose = () => setTimeout(connectWS, 1500);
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
  if (window.innerWidth <= 860) switchMobileTab('trade');
}

document.getElementById('btn-sell').onclick = () => sendOrder('SELL');
document.getElementById('btn-buy').onclick = () => sendOrder('BUY');
document.getElementById('btn-place-pending').onclick = () => sendOrder(document.getElementById('order-type').value);
document.getElementById('oct-sell').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'SELL', lots: document.getElementById('oct-lots').value }));
document.getElementById('oct-buy').onclick = () => ws?.send(JSON.stringify({ type: 'place_order', symbol: activeSymbol, orderType: 'BUY', lots: document.getElementById('oct-lots').value }));

function updateHeaderForTab(tab) {
  const isMob = window.innerWidth <= 860;
  document.getElementById('chart-toolbar-icons').classList.toggle('hidden', isMob ? tab !== 'chart' : false);
  document.getElementById('trade-toolbar-icons').classList.toggle('hidden', !isMob || tab !== 'trade');
  document.getElementById('quotes-toolbar-icons').classList.toggle('hidden', !isMob || tab !== 'quotes');
  document.getElementById('history-toolbar-icons').classList.toggle('hidden', !isMob || tab !== 'history');
  document.getElementById('trade-summary-card').classList.toggle('hidden', isMob && tab !== 'trade');
  document.getElementById('hist-subtabs').classList.toggle('hidden', isMob ? tab !== 'history' : activeDesktopTab !== 'history');

  const titles = { quotes: 'Quotes', chart: '', trade: 'Trade', history: 'History', messages: 'Messages', ticket: 'New Order', journal: 'Journal' };
  const titleEl = document.getElementById('top-title');
  titleEl.style.color = '#111827';
  titleEl.textContent = isMob ? (titles[tab] ?? 'NexaTrade') : 'NexaTrade';
  document.getElementById('top-subtitle').classList.toggle('hidden', !isMob || tab !== 'history');
}

document.querySelectorAll('.tb-tab').forEach(tab => {
  tab.onclick = () => {
    activeDesktopTab = tab.dataset.tb;
    document.querySelectorAll('.tb-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tb-pane').forEach(p => p.classList.remove('active'));
    tab.classList.add('active'); document.getElementById(`pane-${activeDesktopTab}`).classList.add('active');
    document.getElementById('hist-subtabs').classList.toggle('hidden', window.innerWidth <= 860 ? activeMobileTab !== 'history' : activeDesktopTab !== 'history');
    if (activeDesktopTab === 'messages' && currentAccount) { seenMessages = currentAccount.messages.length; localStorage.setItem('nexatrade_seen_msgs', String(seenMessages)); renderAccount(currentAccount); }
  };
});

function switchMobileTab(tab) {
  activeMobileTab = tab;
  document.querySelectorAll('.mnav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('[data-mobile-view]').forEach(el => el.classList.remove('active-mobile'));

  if (tab === 'quotes') document.querySelector('[data-mobile-view="quotes"]').classList.add('active-mobile');
  if (tab === 'chart') document.querySelector('[data-mobile-view="chart"]').classList.add('active-mobile');
  if (tab === 'trade') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="positions"]').click(); }
  if (tab === 'history') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="history"]').click(); }
  if (tab === 'messages') { document.querySelector('[data-mobile-view="trade"]').classList.add('active-mobile'); document.querySelector('.tb-tab[data-tb="messages"]').click(); }
  if (tab === 'ticket') document.querySelector('[data-mobile-view="trade-ticket"]').classList.add('active-mobile');
  updateHeaderForTab(tab);
  if (currentAccount) renderAccount(currentAccount);
}
document.querySelectorAll('.mnav-btn').forEach(btn => { btn.onclick = () => switchMobileTab(btn.dataset.tab); });
document.getElementById('trade-new-btn').onclick = () => switchMobileTab('ticket');
document.getElementById('trade-sort-btn').onclick = () => ws?.send(JSON.stringify({ type: 'switch_account', accountId, mode: accountMode }));

function updateModalModeUI() {
  document.getElementById('mode-demo-btn').classList.toggle('active', modalSelectedMode === 'DEMO');
  document.getElementById('mode-real-btn').classList.toggle('active', modalSelectedMode === 'REAL');
  document.getElementById('reset-account-btn').classList.toggle('hidden', modalSelectedMode === 'REAL');
  document.getElementById('mode-hint').textContent = modalSelectedMode === 'DEMO'
    ? 'Demo trades use simulated funds and sync live across all devices.'
    : 'Real mode routes via brokers/realBroker.js to an external licensed trading platform.';
}
document.getElementById('mode-demo-btn').onclick = () => { modalSelectedMode = 'DEMO'; if (document.getElementById('account-id-input').value.startsWith('REAL')) document.getElementById('account-id-input').value = 'DEMO-1001'; updateModalModeUI(); };
document.getElementById('mode-real-btn').onclick = () => { modalSelectedMode = 'REAL'; if (document.getElementById('account-id-input').value.startsWith('DEMO')) document.getElementById('account-id-input').value = 'REAL-1001'; updateModalModeUI(); };
document.getElementById('switch-account-btn').onclick = () => {
  const val = document.getElementById('account-id-input').value.trim().toUpperCase();
  if (val) { accountId = val; accountMode = modalSelectedMode; localStorage.setItem('nexatrade_account', accountId); localStorage.setItem('nexatrade_mode', accountMode); ws?.send(JSON.stringify({ type: 'switch_account', accountId, mode: accountMode })); accountsPage.classList.add('hidden'); }
};
document.getElementById('reset-account-btn').onclick = () => { ws?.send(JSON.stringify({ type: 'reset_account' })); accountsPage.classList.add('hidden'); };

window.addEventListener('resize', () => updateHeaderForTab(activeMobileTab));
updateHeaderForTab(activeMobileTab);
connectWS();