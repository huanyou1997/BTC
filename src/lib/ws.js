/* =====================================================================
   ws.js — Bybit v5 公共 WebSocket (毫秒级推送)
   订阅 tickers / orderbook.50 / publicTrade, 维护本地盘口快照+增量,
   节流后回吐合并状态 (价格/盘口/资金费率/持仓/主动成交)。
   WS 不依赖时间级别(K线仍走 REST 播种); 断线指数退避并切换镜像域名重连。
   若 WS 始终连不上(地区限制等), 上层会自动退回 REST 轮询。
   ===================================================================== */

const WS_URLS = [
  "wss://stream.bybit.com/v5/public/linear",
  "wss://stream.bytick.com/v5/public/linear",
];

export function createBybitWS({ symbol = "BTCUSDT", onState, onStatus, throttleMs = 180, tradeWindowMs = 60000 } = {}) {
  let ws, pingTimer, emitTimer, reconnectTimer, urlIdx = 0, attempts = 0, closed = false, dirty = false;
  const bids = new Map(), asks = new Map();
  let ticker = {}, trades = [];

  const status = (s) => onStatus && onStatus(s);

  function connect() {
    if (closed) return;
    status(attempts ? "reconnecting" : "connecting");
    try { ws = new WebSocket(WS_URLS[urlIdx]); }
    catch { return scheduleReconnect(); }
    ws.onopen = () => {
      attempts = 0; status("open");
      try { ws.send(JSON.stringify({ op: "subscribe", args: [`tickers.${symbol}`, `orderbook.50.${symbol}`, `publicTrade.${symbol}`] })); } catch {}
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { try { ws.send(JSON.stringify({ op: "ping" })); } catch {} }, 20000);
    };
    ws.onmessage = (ev) => handle(ev.data);
    ws.onerror = () => { try { ws.close(); } catch {} };
    ws.onclose = () => { clearInterval(pingTimer); if (!closed) scheduleReconnect(); };
  }

  function scheduleReconnect() {
    attempts++; status("reconnecting");
    urlIdx = (urlIdx + 1) % WS_URLS.length;             // 交替镜像域名
    const delay = Math.min(15000, 800 * Math.pow(1.6, Math.min(attempts, 8)));
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, delay);
  }

  function applyBook(rows, map) {
    if (!rows) return;
    for (const [p, q] of rows) { const price = +p, qty = +q; if (qty === 0) map.delete(price); else map.set(price, qty); }
  }

  function handle(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.op === "pong" || m.op === "ping" || m.ret_msg === "pong" || m.success !== undefined) return;
    if (!m.topic) return;
    if (m.topic.startsWith("orderbook")) {
      const d = m.data; if (!d) return;
      if (m.type === "snapshot") { bids.clear(); asks.clear(); }
      applyBook(d.b, bids); applyBook(d.a, asks); dirty = true;
    } else if (m.topic.startsWith("tickers")) {
      if (m.data) { ticker = { ...ticker, ...m.data }; dirty = true; }
    } else if (m.topic.startsWith("publicTrade")) {
      const now = Date.now();
      for (const t of m.data || []) trades.push({ t: +t.T || now, side: t.S, size: +t.v || 0 });
      const cut = now - tradeWindowMs;
      while (trades.length && trades[0].t < cut) trades.shift();
      if (trades.length > 600) trades.splice(0, trades.length - 600);
      dirty = true;
    }
    scheduleEmit();
  }

  function scheduleEmit() {
    if (emitTimer) return;
    emitTimer = setTimeout(() => { emitTimer = null; if (dirty) { dirty = false; emit(); } }, throttleMs);
  }

  function emit() {
    const bidsArr = [...bids.entries()].sort((a, b) => b[0] - a[0]).slice(0, 50);
    const asksArr = [...asks.entries()].sort((a, b) => a[0] - b[0]).slice(0, 50);
    let tb = 0, ts = 0;
    for (const t of trades) { if (t.side === "Buy") tb += t.size; else if (t.side === "Sell") ts += t.size; }
    const t = ticker;
    const mid = bidsArr[0] && asksArr[0] ? (bidsArr[0][0] + asksArr[0][0]) / 2 : 0;
    onState && onState({
      price: +t.lastPrice || mid || 0,
      bid: +t.bid1Price || (bidsArr[0] && bidsArr[0][0]) || 0,
      ask: +t.ask1Price || (asksArr[0] && asksArr[0][0]) || 0,
      change24h: +t.price24hPcnt || 0,
      high24h: +t.highPrice24h || 0, low24h: +t.lowPrice24h || 0,
      vol: +t.volume24h || 0, volVal: +t.turnover24h || 0, oi: +t.openInterest || 0,
      funding: (t.fundingRate !== undefined && t.fundingRate !== "") ? { rate: +t.fundingRate, nextTime: +t.nextFundingTime || 0 } : null,
      book: { bids: bidsArr, asks: asksArr },
      taker: tb + ts > 0 ? { buy: tb, sell: ts } : null,
    });
  }

  connect();
  return {
    close() {
      closed = true;
      clearInterval(pingTimer); clearTimeout(reconnectTimer); clearTimeout(emitTimer);
      try { ws && ws.close(); } catch {}
      status("closed");
    },
  };
}
