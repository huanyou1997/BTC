/* =====================================================================
   binance.js — Binance 合约多空账户比 (用于多所交叉验证)
   经 /binance 反向代理 → fapi.binance.com (规避 CORS)。
   纯只读; 任何失败都静默返回 null, 由上层降级 (绝不影响核心信号)。
   ===================================================================== */

const BIN_PERIOD = { "15m": "15m", "1h": "1h", "4h": "4h" };

export async function fetchBinanceLS(tf) {
  const period = BIN_PERIOD[tf] || "4h";
  // 同时取「全市场账户多空比」与「大户持仓多空比」, 任一可用即返回
  const urls = [
    `/binance/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=${period}&limit=1`,
    `/binance/futures/data/topLongShortPositionRatio?symbol=BTCUSDT&period=${period}&limit=1`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) continue;
      const j = await res.json();
      const d = Array.isArray(j) ? j[0] : null;
      if (!d) continue;
      const long = +d.longAccount, short = +d.shortAccount;
      if (isFinite(long) && isFinite(short) && long + short > 0) {
        const name = url.includes("global") ? "Binance" : "Binance大户";
        return { name, long, short };
      }
    } catch { /* 下一个 */ }
  }
  return null;
}

/* 备用: Binance 资金费率 (premiumIndex) — 当前未并入, 预留扩展 */
export async function fetchBinanceFunding() {
  try {
    const res = await fetch(`/binance/fapi/v1/premiumIndex?symbol=BTCUSDT`, { headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const d = await res.json();
    const rate = +d.lastFundingRate;
    return isFinite(rate) ? { rate, nextTime: +d.nextFundingTime || 0 } : null;
  } catch { return null; }
}
