/* =====================================================================
   indicators.js — 纯规则量化引擎 (无任何依赖)
   输入: 规范化后的 {ticker, candles, book} (数值)
   输出: UI 直接消费的 data 对象
   所有信号由确定性规则计算, 同样输入必得同样输出。
   ===================================================================== */

/* ---------- 基础数学 ---------- */
const sum = (a) => a.reduce((s, x) => s + x, 0);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const last = (a) => a[a.length - 1];
const avg = (a) => (a.length ? sum(a) / a.length : 0);

function sma(values, period) {
  if (values.length < period) return null;
  return sum(values.slice(-period)) / period;
}

// 完整 EMA 序列 (用 SMA 播种)
function emaSeries(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const out = [];
  let prev = sum(values.slice(0, period)) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
const ema = (values, period) => last(emaSeries(values, period)) ?? null;

// Wilder RSI, 返回整段序列 (与 closes 对齐, 前 period 个为 null)
function rsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgG = gain / period, avgL = loss / period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    avgG = (avgG * (period - 1) + g) / period;
    avgL = (avgL * (period - 1) + l) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

// Wilder ATR
function atr(highs, lows, closes, period = 14) {
  const n = closes.length;
  if (n < period + 1) return null;
  const tr = [];
  for (let i = 1; i < n; i++) {
    tr.push(Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    ));
  }
  let a = sum(tr.slice(0, period)) / period;
  for (let i = period; i < tr.length; i++) a = (a * (period - 1) + tr[i]) / period;
  return a;
}

// 线性回归斜率 (每根K线的价格变化), 用最小二乘
function linregSlope(values) {
  const n = values.length;
  if (n < 2) return 0;
  const xs = [...Array(n).keys()];
  const mx = sum(xs) / n, my = sum(values) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (values[i] - my); den += (xs[i] - mx) ** 2; }
  return den === 0 ? 0 : num / den;
}

// Kaufman 效率比: 净位移 / 总路程  → 1=强趋势, 0=纯震荡
function efficiencyRatio(closes, period) {
  if (closes.length < period + 1) return 0;
  const seg = closes.slice(-(period + 1));
  const net = Math.abs(last(seg) - seg[0]);
  let path = 0;
  for (let i = 1; i < seg.length; i++) path += Math.abs(seg[i] - seg[i - 1]);
  return path === 0 ? 0 : net / path;
}

// 摆动高低点 (枢轴), 左右各 k 根更极端
function pivots(highs, lows, k = 2) {
  const ph = [], pl = [];
  for (let i = k; i < highs.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (highs[j] >= highs[i]) isH = false;
      if (lows[j] <= lows[i]) isL = false;
    }
    if (isH) ph.push({ i, price: highs[i] });
    if (isL) pl.push({ i, price: lows[i] });
  }
  return { ph, pl };
}

// 把相近价位聚成支撑/阻力簇 (按触碰次数与新近度计强度)
function clusterLevels(points, tolPct, lastIndex) {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const clusters = [];
  let cur = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const ref = cur[0].price;
    if (Math.abs(sorted[i].price - ref) / ref <= tolPct) cur.push(sorted[i]);
    else { clusters.push(cur); cur = [sorted[i]]; }
  }
  clusters.push(cur);
  return clusters.map((c) => {
    const price = sum(c.map((p) => p.price)) / c.length;
    const recency = Math.max(...c.map((p) => p.i)) / (lastIndex || 1); // 0..1
    return { price, touches: c.length, strength: c.length * (0.6 + 0.4 * recency) };
  });
}

/* ---------- 紧凑格式化 ---------- */
function compact(n) {
  if (!isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(0) + "K";
  return n.toFixed(0);
}
const r0 = (n) => Math.round(n);

/* ---------- RSI 分区 / 背离 ---------- */
function rsiZoneLabel(v) {
  if (v == null) return "—";
  if (v < 30) return "超卖";
  if (v < 45) return "偏弱";
  if (v <= 55) return "中性";
  if (v <= 70) return "偏强";
  return "超买";
}

// 简易背离: 取最近两个枢轴低/高, 比较价格与该处RSI
function detectDivergence(closes, highs, lows, rsiArr) {
  const { ph, pl } = pivots(highs, lows, 2);
  const recent = (arr) => arr.filter((p) => rsiArr[p.i] != null).slice(-2);
  const lows2 = recent(pl), highs2 = recent(ph);
  if (lows2.length === 2) {
    const [a, b] = lows2;
    if (lows[b.i] < lows[a.i] && rsiArr[b.i] > rsiArr[a.i] + 1) return "看涨背离";
  }
  if (highs2.length === 2) {
    const [a, b] = highs2;
    if (highs[b.i] > highs[a.i] && rsiArr[b.i] < rsiArr[a.i] - 1) return "看跌背离";
  }
  return "无";
}

/* =====================================================================
   主分析函数
   ===================================================================== */
export function analyze(nd, tf, risk) {
  const { ticker, candles, book } = nd;
  const o = candles.map((c) => c.o);
  const h = candles.map((c) => c.h);
  const l = candles.map((c) => c.l);
  const c = candles.map((c) => c.c);
  const v = candles.map((c) => c.v);
  const N = c.length;

  const bestBid = book.bids[0]?.[0] ?? ticker.bid;
  const bestAsk = book.asks[0]?.[0] ?? ticker.ask;
  const mid = (bestBid + bestAsk) / 2 || ticker.last;

  /* --- 指标 --- */
  const ema21 = ema(c, Math.min(21, N - 1)) ?? last(c);
  const ema50 = ema(c, Math.min(50, N - 1)) ?? sma(c, Math.min(50, N)) ?? last(c);
  const slope = linregSlope(c.slice(-20));
  const slopePct = (slope / mid) * 100; // %/根
  const er = efficiencyRatio(c, 20);
  const rsiArr = rsiSeries(c, 14);
  const rsi = last(rsiArr.filter((x) => x != null)) ?? 50;
  const rsiPrev = rsiArr.filter((x) => x != null).slice(-2)[0] ?? rsi;
  const atrV = atr(h, l, c, 14) ?? (mid * 0.01);
  const atrPct = (atrV / mid) * 100;
  const divergence = detectDivergence(c, h, l, rsiArr);

  /* --- 量能 --- */
  const recentVol = sma(v, Math.min(6, N)) ?? 0;
  const priorVol = v.length >= 12 ? sum(v.slice(-12, -6)) / 6 : recentVol;
  const volRatio = priorVol ? recentVol / priorVol : 1;
  const volTrend = volRatio > 1.3 ? "近端放量" : volRatio < 0.75 ? "近端缩量" : "量能平稳";

  /* --- 支撑/阻力: 枢轴聚类 + 盘口流动性峰值 --- */
  const piv = pivots(h, l, 2);
  let levelPts = [...piv.ph, ...piv.pl];
  // 盘口大挂单作为额外候选 (近端流动性墙)
  const allQty = [...book.bids, ...book.asks].map((x) => x[1]);
  const qThresh = (sma(allQty, allQty.length) ?? 0) * 2.2;
  for (const [p, q] of [...book.bids, ...book.asks]) if (q >= qThresh) levelPts.push({ i: N - 1, price: p });
  const clusters = clusterLevels(levelPts, 0.0025, N - 1);
  const above = clusters.filter((x) => x.price > mid * 1.0005).sort((a, b) => a.price - b.price);
  const below = clusters.filter((x) => x.price < mid * 0.9995).sort((a, b) => b.price - a.price);
  const recentHigh = Math.max(...h.slice(-30));
  const recentLow = Math.min(...l.slice(-30));
  const resistance = (above.slice(0, 3).map((x) => r0(x.price)));
  const support = (below.slice(0, 3).map((x) => r0(x.price)));
  while (resistance.length < 3) resistance.push(r0(recentHigh + atrV * (resistance.length + 1)));
  while (support.length < 3) support.push(r0(recentLow - atrV * (support.length + 1)));
  const R1 = resistance[0], S1 = support[0];
  const posInRange = clamp((mid - S1) / (R1 - S1 || 1), 0, 1); // 0=贴近支撑, 1=贴近阻力

  /* --- 盘口失衡 (近端 ±0.15%) --- */
  const band = mid * 0.0015;
  const bidBand = sum(book.bids.filter((x) => x[0] >= mid - band).map((x) => x[1]));
  const askBand = sum(book.asks.filter((x) => x[0] <= mid + band).map((x) => x[1]));
  const imbalance = askBand ? bidBand / askBand : 1;
  const longPct = clamp((bidBand / (bidBand + askBand || 1)) * 100, 1, 99);
  const spread = bestAsk - bestBid;
  const depthBtc = bidBand + askBand;
  const spreadBps = (spread / mid) * 1e4;
  const liquidity =
    spreadBps < 1 ? "盘口极紧、深度充裕, 滑点极低"
    : spreadBps < 3 ? "流动性良好, 滑点低"
    : "流动性偏薄, 注意滑点";

  /* --- 衍生品: 资金费率 / 真实多空比 / 主动成交 (缺失则降级, 不影响核心) --- */
  const dv = nd.derivs || {};
  let funding = null, fundingScore = 0;
  if (dv.funding && isFinite(dv.funding.rate)) {
    const rate = dv.funding.rate;                  // 当期 (8h) 小数
    const ratePct = rate * 100;
    const annPct = rate * 3 * 365 * 100;           // 每日结算3次
    fundingScore = clamp(-rate * 18000, -12, 12);  // 正费率=多头拥挤=逆向偏空
    const bias = ratePct > 0.03 ? "多头拥挤·偏空" : ratePct < -0.03 ? "空头拥挤·偏多" : "中性";
    let nextIn = "—";
    if (dv.funding.nextTime) {
      const ms = dv.funding.nextTime - Date.now();
      nextIn = ms > 0 ? `${Math.floor(ms / 3.6e6)}h${Math.floor((ms % 3.6e6) / 6e4)}m` : "即将结算";
    }
    funding = { ratePct: +ratePct.toFixed(4), annPct: +annPct.toFixed(1), nextIn, bias };
  }
  // 多空账户比: 多所交叉验证 (Bybit + Binance), 缺失则盘口失衡代理
  const lsSrc = (dv.lsSources || []).filter((s) => isFinite(s.long) && isFinite(s.short) && s.long + s.short > 0);
  let ls, lsScore = 0;
  if (lsSrc.length) {
    const longs = lsSrc.map((s) => s.long / (s.long + s.short)); // 归一化
    const cLong = avg(longs);
    const spread = Math.max(...longs) - Math.min(...longs);
    const agreement = lsSrc.length < 2 ? "单所" : spread <= 0.06 ? "一致" : spread <= 0.12 ? "略有分歧" : "分歧";
    const dampen = agreement === "分歧" ? 0.4 : agreement === "略有分歧" ? 0.7 : 1;
    lsScore = clamp(-(cLong - 0.5) * 2 * 14, -12, 12) * dampen; // 逆向; 分歧时降权
    ls = {
      sources: lsSrc.map((s) => {
        const L = s.long / (s.long + s.short);
        return { name: s.name, longPct: +(L * 100).toFixed(1), shortPct: +((1 - L) * 100).toFixed(1), ratio: +((1 - L) ? L / (1 - L) : 1).toFixed(2) };
      }),
      consensusLongPct: +(cLong * 100).toFixed(1), consensusShortPct: +((1 - cLong) * 100).toFixed(1),
      ratio: +((1 - cLong) ? cLong / (1 - cLong) : 1).toFixed(2),
      agreement, source: "account",
      bias: cLong > 0.6 ? "散户偏多·逆向偏空" : cLong < 0.4 ? "散户偏空·逆向偏多" : "中性",
    };
  } else {
    const buyR = bidBand / (bidBand + askBand || 1);
    ls = {
      sources: [], consensusLongPct: +(buyR * 100).toFixed(1), consensusShortPct: +((1 - buyR) * 100).toFixed(1),
      ratio: +((1 - buyR) ? buyR / (1 - buyR) : 1).toFixed(2), agreement: "盘口代理", source: "book",
      bias: buyR > 0.6 ? "买盘偏多" : buyR < 0.4 ? "卖盘偏多" : "中性",
    };
  }
  // 主动成交 taker 买卖 (动量确认)
  let taker = null, takerScore = 0;
  if (dv.taker && isFinite(dv.taker.buy)) {
    const tb = dv.taker.buy, ts2 = dv.taker.sell;
    const buyPct = (tb / (tb + ts2 || 1)) * 100;
    takerScore = clamp((buyPct - 50) * 0.4, -8, 8);
    taker = { buyPct: +buyPct.toFixed(0), ratio: +(ts2 ? tb / ts2 : 1).toFixed(2),
      bias: buyPct > 55 ? "主动买盘占优" : buyPct < 45 ? "主动卖盘占优" : "均衡" };
  }

  /* --- 趋势 / 状态 --- */
  const upStack = last(c) > ema21 && ema21 > ema50;
  const downStack = last(c) < ema21 && ema21 < ema50;
  const trend = upStack && slopePct > 0 ? "多头趋势"
    : downStack && slopePct < 0 ? "空头趋势"
    : "震荡/盘整";
  const regime = er >= 0.5 ? "趋势行情" : er <= 0.28 ? "区间盘整" : "过渡/转折";

  /* =================== 评分 (正=偏多) =================== */
  let score = 0;
  score += last(c) > ema21 ? 12 : -12;
  score += ema21 > ema50 ? 12 : -12;
  score += clamp(slopePct * 160, -16, 16);
  // RSI: 强趋势中弱化极值权重
  const trendStrong = er >= 0.5;
  let rsiScore = 0;
  if (rsi < 30) rsiScore = 14; else if (rsi > 70) rsiScore = -14;
  else if (rsi < 40) rsiScore = 6; else if (rsi > 60) rsiScore = -6;
  rsiScore += rsi > rsiPrev ? 4 : -4;
  if (trendStrong) rsiScore *= 0.5;
  score += rsiScore;
  score += clamp((bidBand - askBand) / (bidBand + askBand || 1) * 30, -15, 15);
  score += clamp((0.5 - posInRange) * 2 * 16, -16, 16); // 边缘逻辑
  if (divergence === "看涨背离") score += 8;
  if (divergence === "看跌背离") score -= 8;
  score += fundingScore + lsScore + takerScore;   // 衍生品情绪并入

  /* =================== 方向 + 门控 =================== */
  let dirType = score >= 18 ? "long" : score <= -18 ? "short" : "flat";
  const ranging = regime === "区间盘整";
  if (dirType === "long" && ranging && !(posInRange <= 0.40 || rsi < 30)) dirType = "flat";
  if (dirType === "short" && ranging && !(posInRange >= 0.60 || rsi > 70)) dirType = "flat";

  /* =================== 入场 / 止损 / 止盈 =================== */
  const buf = Math.max(0.6 * atrV, 0.0015 * mid);
  let entryLow, entryHigh, sl, tp1, tp2, label;

  if (dirType === "long") {
    const pivotEntry = ranging ? S1 : Math.min(mid, ema21);
    entryLow = pivotEntry - 0.15 * atrV;
    entryHigh = Math.min(mid * 1.0008, pivotEntry + 0.35 * atrV);
    if (entryHigh <= entryLow) entryHigh = entryLow + 0.4 * atrV;
    const slBase = support.find((s) => s < entryLow) ?? entryLow - 1.2 * atrV;
    sl = slBase - buf;
    tp1 = resistance.find((r) => r > entryHigh + 0.5 * atrV) ?? entryHigh + 2 * atrV;
    tp2 = resistance.find((r) => r > tp1 + 0.5 * atrV) ?? tp1 + 2 * atrV;
    label = ranging ? "区间低位承接" : "顺势回踩做多";
  } else if (dirType === "short") {
    const pivotEntry = ranging ? R1 : Math.max(mid, ema21);
    entryHigh = pivotEntry + 0.15 * atrV;
    entryLow = Math.max(mid * 0.9992, pivotEntry - 0.35 * atrV);
    if (entryLow >= entryHigh) entryLow = entryHigh - 0.4 * atrV;
    const slBase = resistance.find((r) => r > entryHigh) ?? entryHigh + 1.2 * atrV;
    sl = slBase + buf;
    tp1 = support.find((s) => s < entryLow - 0.5 * atrV) ?? entryLow - 2 * atrV;
    tp2 = support.find((s) => s < tp1 - 0.5 * atrV) ?? tp1 - 2 * atrV;
    label = ranging ? "区间高位反手" : "顺势反弹做空";
  }

  let rr1 = 0, rr2 = 0, entryMid = mid;
  if (dirType !== "flat") {
    entryMid = (entryLow + entryHigh) / 2;
    const riskAbs = Math.abs(entryMid - sl);
    rr1 = riskAbs ? Math.abs(tp1 - entryMid) / riskAbs : 0;
    rr2 = riskAbs ? Math.abs(tp2 - entryMid) / riskAbs : 0;
    if (rr1 < 1.5) { dirType = "flat"; label = "等待更优结构 (R/R 不足)"; }
  }

  /* =================== 信心 / 杠杆 / 仓位 =================== */
  let confidence;
  const mag = Math.abs(score);
  if (dirType === "flat") confidence = mag < 18 ? 1 : 2;
  else {
    const aligned = (dirType === "long" && trend === "多头趋势") || (dirType === "short" && trend === "空头趋势");
    const counter = (dirType === "long" && trend === "空头趋势") || (dirType === "short" && trend === "多头趋势");
    let conf = mag >= 60 ? 3 : mag >= 42 ? 2 : mag >= 24 ? 1 : 0; // 结构强度 0..3
    if (aligned) conf += 1;
    if (counter) conf -= 1;
    if (rr1 >= 2.5) conf += 1;
    if (rr1 < 1.7) conf -= 1;
    confidence = clamp(conf + 1, 1, 5); // +1 基准: 有效信号下限为 1
  }

  const profiles = {
    "保守": { lev: [2, 3], pos: [5, 15] },
    "均衡": { lev: [3, 5], pos: [10, 20] },
    "进取": { lev: [5, 10], pos: [20, 40] },
  };
  const prof = profiles[risk] || profiles["均衡"];
  // 波动越大 / 信心越低 → 取低端
  const volFac = clamp(1 - (atrPct - 0.5) / 1.0, 0, 1);   // atr 0.5%→1, 1.5%→0
  const confFac = clamp((confidence - 1) / 4, 0, 1);
  const t = clamp(0.5 * volFac + 0.5 * confFac, 0, 1);
  let levHi = Math.round(prof.lev[0] + (prof.lev[1] - prof.lev[0]) * t);
  // 安全帽: 止损须先于爆仓触发 (留 20% 余量)
  let capped = false;
  if (dirType !== "flat") {
    const slDistPct = Math.abs(entryMid - sl) / entryMid;
    const maxSafeLev = Math.floor(0.8 / slDistPct);
    if (maxSafeLev < levHi) { levHi = Math.max(prof.lev[0], maxSafeLev); capped = true; }
  }
  const leverage = `${prof.lev[0]}–${levHi}×`;
  const posHi = Math.round(prof.pos[0] + (prof.pos[1] - prof.pos[0]) * confFac);
  const position = `${prof.pos[0]}–${posHi}%`;

  /* =================== 文案 =================== */
  const tfLabel = { "5m": "5分钟", "15m": "15分钟", "1h": "1小时", "4h": "4小时" }[tf] || tf;
  const f = (n) => r0(n).toLocaleString("en-US");

  let trigger, invalidation, altPlan = "";
  if (dirType === "long") {
    trigger = `回踩 ${f(entryLow)}–${f(entryHigh)} 企稳, ${tf} 出现下影线/看涨吞没再进场${rsi < 35 ? " (RSI 已偏超卖)" : ""}`;
    invalidation = `${tfLabel}收盘跌破 ${f(sl)} 则多头结构失效`;
    altPlan = `若先冲高至 ${f(R1)} 受阻, 可转看回踩`;
  } else if (dirType === "short") {
    trigger = `反抽 ${f(entryLow)}–${f(entryHigh)} 受压, ${tf} 出现上影线/看跌吞没再进场${rsi > 65 ? " (RSI 已偏超买)" : ""}`;
    invalidation = `${tfLabel}收盘站稳 ${f(sl)} 上方则做空逻辑失效`;
    altPlan = `若先回落至 ${f(S1)} 获支撑, 可转看反弹`;
  } else {
    const edge = posInRange < 0.5 ? `阻力 ${f(R1)}` : `支撑 ${f(S1)}`;
    trigger = `现价处于区间 ${Math.round(posInRange * 100)}% 位置, 非优势位; 等待触及${edge}边缘, 或 RSI 进入超买/超卖再介入`;
    invalidation = "—";
    altPlan = `参考: 上沿 ${f(R1)} 做空 / 下沿 ${f(S1)} 做多`;
  }

  const note = `${volTrend} (近端均量 ${recentVol.toFixed(0)} BTC); ${tfLabel} ATR 波动 ${atrPct.toFixed(2)}%`;
  const longShort = `盘口 ${longPct.toFixed(0)}%多 / ${(100 - longPct).toFixed(0)}%空 — 近端挂单失衡 (代理指标, 非交易所真实账户多空比)`;

  return {
    price: r0(mid), ts: new Date(ticker.t || Date.now()).toISOString(),
    change24h: +(ticker.change * 100).toFixed(2), high24h: r0(ticker.high), low24h: r0(ticker.low),
    regime, trend, rsi: +rsi.toFixed(1), rsiZone: rsiZoneLabel(rsi),
    atrPct: +atrPct.toFixed(2), divergence,
    volume: {
      v24hBtc: r0(ticker.vol), v24hUsd: compact(ticker.volVal),
      oiBtc: r0(ticker.oi), oiUsd: compact(ticker.oi * mid), note,
    },
    book: {
      bidBtc: +bidBand.toFixed(2), askBtc: +askBand.toFixed(2),
      imbalance: +imbalance.toFixed(2), spread: +spread.toFixed(1), liquidity,
    },
    longShort, support, resistance,
    funding, ls, taker,
    spark: c.slice(-24).map(r0),
    signal: {
      dir: dirType === "long" ? "做多" : dirType === "short" ? "做空" : "观望",
      dirType, label, confidence, timeframe: tfLabel,
      entryLow: dirType === "flat" ? S1 : r0(entryLow),
      entryHigh: dirType === "flat" ? R1 : r0(entryHigh),
      sl: dirType === "flat" ? null : r0(sl),
      tp1: dirType === "flat" ? null : r0(tp1),
      tp2: dirType === "flat" ? null : r0(tp2),
      rr1: +rr1.toFixed(1), rr2: +rr2.toFixed(1),
      leverage, position, trigger, invalidation, altPlan,
      cappedNote: capped ? "杠杆已按止损距离下调以确保止损先于爆仓" : "",
    },
  };
}
