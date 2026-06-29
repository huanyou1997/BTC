/* =====================================================================
   api.js — Bybit v5 公开行情客户端 (浏览器直连, 纯只读)
   选用 Bybit 是因为它单一数据源即可提供:
     · 价格 / 24h / 持仓量 OI   (market/tickers)
     · K线                      (market/kline)
     · 盘口深度                 (market/orderbook)
     · 资金费率 + 下次结算      (market/tickers.fundingRate / nextFundingTime)
     · 真实多空账户比           (market/account-ratio)
     · 主动成交买卖流           (market/recent-trade)
   所有请求经 /api 反向代理 (vercel.json / netlify.toml / vite dev) 规避 CORS;
   /api2 指向 api.bytick.com 作为域名级容灾。
   速度: 5 个端点 Promise.allSettled 并行; 核心三项必需, 衍生项尽力而为。
   ===================================================================== */

const BASES = ["/api", "/mirror"];        // /api→api.bybit.com  /mirror→api.bytick.com
const SYMBOL = "BTCUSDT";

import { fetchBinanceLS } from "./binance.js";

const KLINE_INTERVAL = { "15m": "15", "1h": "60", "4h": "240" };
const RATIO_PERIOD  = { "15m": "15min", "1h": "1h", "4h": "4h" };

async function call(path) {
  let lastErr;
  for (const base of BASES) {
    try {
      const res = await fetch(base + path, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.retCode !== undefined && j.retCode !== 0) throw new Error(`retCode ${j.retCode} ${j.retMsg || ""}`);
      return j.result || j;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("请求失败");
}

/* ---------- 规范化 (导出以便测试) ---------- */
export function normTicker(result) {
  const d = (result.list && result.list[0]) || {};
  return {
    last: +d.lastPrice, high: +d.highPrice24h, low: +d.lowPrice24h,
    change: +d.price24hPcnt || 0,                 // 小数, 如 -0.0043
    vol: +d.volume24h || 0,                        // BTC
    volVal: +d.turnover24h || 0,                   // USD
    oi: +d.openInterest || 0,                      // BTC
    bid: +d.bid1Price || 0, ask: +d.ask1Price || 0,
    t: Date.now(),
    funding: (d.fundingRate !== undefined && d.fundingRate !== "")
      ? { rate: +d.fundingRate, nextTime: +d.nextFundingTime || 0 } : null,
  };
}

export function normKline(result) {
  // Bybit list 为「新→旧」, 元素 [start, open, high, low, close, volume, turnover]
  const arr = result.list || [];
  return arr
    .map((r) => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }))
    .filter((k) => isFinite(k.o) && isFinite(k.c))
    .sort((a, b) => a.t - b.t);
}

export function normBook(result) {
  const bids = (result.b || []).map((r) => [+r[0], +r[1]]).filter((r) => isFinite(r[0])).sort((a, b) => b[0] - a[0]);
  const asks = (result.a || []).map((r) => [+r[0], +r[1]]).filter((r) => isFinite(r[0])).sort((a, b) => a[0] - b[0]);
  return { bids, asks };
}

export function normAccountRatio(result) {
  const d = result.list && result.list[0];
  if (!d) return null;
  const buy = +d.buyRatio, sell = +d.sellRatio;
  return isFinite(buy) && isFinite(sell) ? { buy, sell } : null;
}

export function normTaker(result) {
  let b = 0, s = 0;
  for (const t of result.list || []) {
    const sz = +t.size || 0;
    if (t.side === "Buy") b += sz; else if (t.side === "Sell") s += sz;
  }
  return b + s > 0 ? { buy: b, sell: s } : null;
}

/* ---------- 并行抓取 ---------- */
export async function fetchAll(tf) {
  const intv = KLINE_INTERVAL[tf] || "240";
  const period = RATIO_PERIOD[tf] || "4h";
  const reqs = [
    call(`/v5/market/tickers?category=linear&symbol=${SYMBOL}`),
    call(`/v5/market/kline?category=linear&symbol=${SYMBOL}&interval=${intv}&limit=200`),
    call(`/v5/market/orderbook?category=linear&symbol=${SYMBOL}&limit=50`),
    call(`/v5/market/account-ratio?category=linear&symbol=${SYMBOL}&period=${period}&limit=1`),
    call(`/v5/market/recent-trade?category=linear&symbol=${SYMBOL}&limit=60`),
    fetchBinanceLS(tf),                                  // 跨所多空比 (Binance)
  ];
  const r = await Promise.allSettled(reqs);
  const val = (i) => (r[i].status === "fulfilled" ? r[i].value : null);
  const tk = val(0), kl = val(1), bk = val(2), ar = val(3), rt = val(4), bin = val(5);

  if (!tk || !kl || !bk) {
    const errs = r.slice(0, 3).filter((x) => x.status === "rejected").map((x) => x.reason && x.reason.message).join("; ");
    throw new Error("核心行情获取失败 (可能跨域/地区受限, 见 README 配置代理): " + (errs || "未知"));
  }
  const ticker = normTicker(tk);
  // 多所多空比来源: Bybit (account-ratio) + Binance (global/大户)
  const lsSources = [];
  const bybitLS = ar ? normAccountRatio(ar) : null;
  if (bybitLS) lsSources.push({ name: "Bybit", long: bybitLS.buy, short: bybitLS.sell });
  if (bin) lsSources.push(bin);
  const derivs = {
    funding: ticker.funding,
    lsSources,
    taker: rt ? normTaker(rt) : null,
  };
  delete ticker.funding;
  return { ticker, candles: normKline(kl), book: normBook(bk), derivs };
}

export { SYMBOL };
