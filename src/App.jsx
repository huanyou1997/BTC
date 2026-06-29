import { useState, useEffect, useCallback, useRef } from "react";
import {
  Activity, RefreshCw, AlertTriangle, BarChart3, Percent,
  Scale, Waves, Layers, Zap, ShieldAlert, Bell,
} from "lucide-react";
import { fetchAll } from "./lib/api.js";
import { analyze } from "./lib/indicators.js";
import { createBybitWS } from "./lib/ws.js";
import { diffNotifications, fire, requestPermission, supported } from "./lib/notify.js";

/* BTCUSDT 永续 · 纯规则实时信号 (Bybit WS 推送 + Binance 多空交叉验证 + 本地通知) */

const C = {
  bg: "#0A0D13", bg2: "#0E121B", panel: "#121826", panelHi: "#161D2C",
  border: "#1F2738", txt: "#E7ECF5", sub: "#8B95A9", faint: "#5C6679",
  green: "#0ECB81", red: "#F6465D", gold: "#F0B90B", goldD: "#A9810A", blue: "#4F9DFF",
};
const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const fmt = (v) => (typeof v === "number" && isFinite(v) ? nf0.format(v) : "—");
const fmtRange = (a, b) => (typeof a === "number" && typeof b === "number" ? `${fmt(a)} – ${fmt(b)}` : "—");
const pctStr = (v) => (typeof v === "number" ? `${v > 0 ? "+" : ""}${v}%` : "—");

const INITIAL = {
  price: 0, ts: "", change24h: 0, high24h: 0, low24h: 0,
  regime: "—", trend: "—", rsi: 50, rsiZone: "—", atrPct: 0, divergence: "无",
  volume: { v24hBtc: 0, v24hUsd: "—", oiBtc: 0, oiUsd: "—", note: "正在加载行情…" },
  book: { bidBtc: 0, askBtc: 0, imbalance: 1, spread: 0, liquidity: "—" },
  ls: { sources: [], consensusLongPct: 50, consensusShortPct: 50, ratio: 1, agreement: "—", bias: "—", source: "book" },
  funding: null, taker: null, support: [0, 0, 0], resistance: [0, 0, 0],
  spark: [], signal: {
    dir: "观望", dirType: "flat", label: "加载中", confidence: 1, timeframe: "—",
    entryLow: 0, entryHigh: 0, sl: null, tp1: null, tp2: null, rr1: 0, rr2: 0,
    leverage: "—", position: "—", trigger: "正在获取实时行情并计算…", invalidation: "—", altPlan: "", cappedNote: "",
  },
};

const dirMeta = (t) =>
  t === "long" ? { c: C.green, label: "做多 LONG", arrow: "▲" }
  : t === "short" ? { c: C.red, label: "做空 SHORT", arrow: "▼" }
  : { c: C.gold, label: "观望 WAIT", arrow: "■" };
const biasColor = (s) => (s && s.includes("偏空") ? C.red : s && s.includes("偏多") ? C.green : C.txt);
const agreeColor = (a) => (a === "一致" ? C.green : a === "略有分歧" ? C.gold : a === "分歧" ? C.red : C.faint);
const wsMeta = (s) =>
  s === "open" ? { label: "⚡ 实时推送", color: C.green }
  : s === "connecting" ? { label: "连接中…", color: C.gold }
  : s === "reconnecting" ? { label: "重连中…", color: C.gold }
  : { label: "REST 轮询", color: C.faint };

function liveCandles(base, price) {
  if (!base || !base.length || !isFinite(price)) return base;
  const arr = base.slice();
  const lc = { ...arr[arr.length - 1] };
  lc.c = price; lc.h = Math.max(lc.h, price); lc.l = Math.min(lc.l, price);
  arr[arr.length - 1] = lc;
  return arr;
}

/* ---------- 小组件 ---------- */
function Stars({ n }) {
  return <span style={{ letterSpacing: 1 }}>{[1, 2, 3, 4, 5].map((i) =>
    <span key={i} style={{ color: i <= n ? C.gold : "#39414F", fontSize: 15 }}>★</span>)}</span>;
}
function Spark({ data, up }) {
  if (!data || data.length < 2) return null;
  const w = 280, h = 50, p = 3;
  const min = Math.min(...data), max = Math.max(...data), rng = max - min || 1;
  const pts = data.map((v, i) => [p + (i / (data.length - 1)) * (w - 2 * p), p + (1 - (v - min) / rng) * (h - 2 * p)]);
  const line = pts.map((pt, i) => (i ? "L" : "M") + pt[0].toFixed(1) + " " + pt[1].toFixed(1)).join(" ");
  const area = `M${pts[0][0].toFixed(1)} ${h - p} ` + pts.map((pt) => "L" + pt[0].toFixed(1) + " " + pt[1].toFixed(1)).join(" ") + ` L${pts[pts.length - 1][0].toFixed(1)} ${h - p} Z`;
  const col = up ? C.green : C.red;
  return (
    <svg width="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ display: "block" }}>
      <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={col} stopOpacity="0.30" /><stop offset="100%" stopColor={col} stopOpacity="0" />
      </linearGradient></defs>
      <path d={area} fill="url(#sg)" /><path d={line} fill="none" stroke={col} strokeWidth="1.5" />
    </svg>
  );
}
function Panel({ icon: Icon, title, accent, children }) {
  return (
    <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Icon size={15} color={accent || C.sub} strokeWidth={2.2} />
        <span style={{ fontSize: 12, letterSpacing: 1.2, color: C.sub, fontWeight: 600 }}>{title}</span>
      </div>
      {children}
    </div>
  );
}
function KV({ k, v, vc }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
      <span style={{ fontSize: 12.5, color: C.sub }}>{k}</span>
      <span style={{ fontSize: 13.5, color: vc || C.txt, fontFamily: "ui-monospace, Menlo, monospace", fontWeight: 600 }}>{v}</span>
    </div>
  );
}
function Chip({ label, value, color }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, background: C.bg2, border: `1px solid ${C.border}`, borderRadius: 7, padding: "3px 9px", fontSize: 11.5 }}>
      <span style={{ color: C.faint }}>{label}</span>
      <span style={{ color: color || C.txt, fontWeight: 700, fontFamily: "ui-monospace, monospace" }}>{value}</span>
    </span>
  );
}
function Badge({ text, color }) {
  return <span style={{ fontSize: 10, fontWeight: 700, color, border: `1px solid ${color}66`, borderRadius: 5, padding: "1px 6px" }}>{text}</span>;
}
function Bar({ ratio }) {
  const longPct = Math.max(8, Math.min(92, (ratio / (ratio + 1)) * 100));
  return <div style={{ display: "flex", height: 6, borderRadius: 4, overflow: "hidden", background: C.red, marginTop: 2 }}>
    <div style={{ width: `${longPct}%`, background: C.green }} />
  </div>;
}
function Level({ color, tag, v }) {
  return <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
    <span style={{ fontSize: 10.5, fontWeight: 700, color, border: `1px solid ${color}55`, borderRadius: 5, padding: "1px 6px" }}>{tag}</span>
    <span style={{ fontSize: 14, fontWeight: 700, color: C.txt, fontFamily: "ui-monospace, Menlo, monospace" }}>{fmt(v)}</span>
  </div>;
}
function Ladder({ sig }) {
  const { sl, entryLow, entryHigh, tp1, tp2 } = sig;
  const vals = [sl, entryLow, entryHigh, tp1, tp2].filter((v) => typeof v === "number");
  if (vals.length < 4) return null;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const padv = (hi - lo) * 0.08 || 1; lo -= padv; hi += padv;
  const pct = (v) => ((hi - v) / (hi - lo)) * 100;
  const entryMid = (entryLow + entryHigh) / 2, risk = Math.abs(entryMid - sl);
  const rr = (tp) => (risk ? (Math.abs(entryMid - tp) / risk).toFixed(1) : "—");
  const Line = ({ v, color, label }) => (
    <div style={{ position: "absolute", left: 0, right: 0, top: `${pct(v)}%` }}>
      <div style={{ borderTop: `1.5px solid ${color}`, opacity: 0.9 }} />
      <div style={{ position: "absolute", right: 0, top: -11, background: C.bg2, border: `1px solid ${color}`, borderRadius: 6, padding: "2px 7px", fontSize: 11, color, fontFamily: "ui-monospace, monospace", fontWeight: 700, whiteSpace: "nowrap" }}>{label}</div>
    </div>
  );
  return (
    <div style={{ position: "relative", height: 230, margin: "6px 4px 2px 4px" }}>
      <div style={{ position: "absolute", left: 0, right: 0, top: `${pct(entryHigh)}%`, height: `${pct(entryLow) - pct(entryHigh)}%`, background: "rgba(240,185,11,0.10)", borderTop: `1px dashed ${C.gold}`, borderBottom: `1px dashed ${C.gold}` }}>
        <div style={{ position: "absolute", left: 0, top: "50%", transform: "translateY(-50%)", background: C.bg2, border: `1px solid ${C.gold}`, borderRadius: 6, padding: "2px 7px", fontSize: 11, color: C.gold, fontFamily: "ui-monospace, monospace", fontWeight: 700, whiteSpace: "nowrap" }}>入场 {fmtRange(entryLow, entryHigh)}</div>
      </div>
      <Line v={sl} color={C.red} label={`止损 ${fmt(sl)}`} />
      <Line v={tp1} color={C.green} label={`止盈1 ${fmt(tp1)} · 1:${rr(tp1)}`} />
      <Line v={tp2} color={C.green} label={`止盈2 ${fmt(tp2)} · 1:${rr(tp2)}`} />
    </div>
  );
}
function Field({ e, k, v, mono, vc }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
      <span style={{ width: 18, fontSize: 13 }}>{e}</span>
      <span style={{ fontSize: 12.5, color: C.sub, width: 78, flexShrink: 0 }}>{k}</span>
      <span style={{ fontSize: 14, color: vc || C.txt, fontWeight: 700, fontFamily: mono ? "ui-monospace, Menlo, monospace" : "inherit" }}>{v}</span>
    </div>
  );
}
function Note({ color, label, text }) {
  if (!text || text === "—") return null;
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
      <span style={{ flexShrink: 0, fontSize: 10.5, fontWeight: 700, color, border: `1px solid ${color}66`, borderRadius: 5, padding: "1px 6px", marginTop: 1 }}>{label}</span>
      <span style={{ fontSize: 12.5, color: C.sub, lineHeight: 1.5 }}>{text}</span>
    </div>
  );
}
function Group({ label, children }) {
  return <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
    <span style={{ fontSize: 11, color: C.faint, letterSpacing: 1 }}>{label}</span>{children}
  </div>;
}
function WsPill({ status }) {
  const m = wsMeta(status), live = status === "open";
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 700, color: m.color, border: `1px solid ${m.color}66`, borderRadius: 20, padding: "1px 8px" }}>
    <span style={{ width: 6, height: 6, borderRadius: 6, background: m.color, animation: live ? "pulse 1.2s infinite" : "none" }} />{m.label}
  </span>;
}

function SignalCard({ data }) {
  const sig = data.signal, m = dirMeta(sig.dirType), flat = sig.dirType === "flat";
  const rsiColor = data.rsi < 35 ? C.green : data.rsi > 65 ? C.red : C.txt;
  return (
    <div style={{ background: `linear-gradient(180deg, ${C.panelHi}, ${C.panel})`, border: `1px solid ${m.c}55`, borderRadius: 14, overflow: "hidden", boxShadow: `0 0 0 1px ${m.c}18, 0 18px 40px -24px ${m.c}` }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: `1px solid ${C.border}`, background: `${m.c}10` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: m.c, fontWeight: 800, fontSize: 17 }}><span style={{ fontSize: 13 }}>{m.arrow}</span>{m.label}</span>
          <span style={{ fontSize: 12, color: C.sub }}>{sig.label}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ fontSize: 11, color: C.faint }}>信心</span><Stars n={sig.confidence} />
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 7, padding: "10px 16px 0" }}>
        <Chip label="RSI" value={`${data.rsi} ${data.rsiZone}`} color={rsiColor} />
        <Chip label="ATR" value={`${data.atrPct}%`} />
        <Chip label="资金" value={data.funding ? pctStr(data.funding.ratePct) : "—"} color={data.funding ? biasColor(data.funding.bias) : C.faint} />
        <Chip label="多空" value={data.ls.ratio} color={biasColor(data.ls.bias)} />
        {data.ls.sources.length >= 2 ? <Chip label="验证" value={data.ls.agreement} color={agreeColor(data.ls.agreement)} /> : null}
        <Chip label="状态" value={data.regime} color={C.blue} />
        {data.divergence !== "无" ? <Chip label="背离" value={data.divergence} color={data.divergence.includes("涨") ? C.green : C.red} /> : null}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.05fr 0.95fr", gap: 0 }}>
        <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 9, borderRight: `1px solid ${C.border}` }}>
          <Field e="⏱" k="时间级别" v={sig.timeframe} />
          <Field e="🎯" k={flat ? "参考区间" : "开仓区间"} v={fmtRange(sig.entryLow, sig.entryHigh)} mono />
          <Field e="💔" k="止损位" v={fmt(sig.sl)} mono vc={C.red} />
          <Field e="❤️" k="止盈位" v={sig.tp1 ? `${fmt(sig.tp1)}  /  ${fmt(sig.tp2)}` : "—"} mono vc={C.green} />
          <Field e="⚖️" k="收益风险比" v={flat ? "—" : `1:${sig.rr1}  /  1:${sig.rr2}`} mono vc={C.gold} />
          <Field e="✖️" k="建议杠杆" v={sig.leverage} mono />
          <Field e="🔶" k="仓位占比" v={sig.position} mono />
        </div>
        <div style={{ padding: "8px 12px 6px" }}>
          {flat ? (
            <div style={{ height: 230, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, color: C.gold, textAlign: "center" }}>
              <Zap size={26} /><span style={{ fontSize: 13, fontWeight: 700 }}>观望 · 等待触发</span>
              <span style={{ fontSize: 11.5, color: C.sub, padding: "0 10px" }}>当前价非优势位</span>
            </div>
          ) : <Ladder sig={sig} />}
        </div>
      </div>

      <div style={{ padding: "12px 16px", borderTop: `1px solid ${C.border}`, display: "flex", flexDirection: "column", gap: 8 }}>
        <Note color={C.blue} label="触发条件" text={sig.trigger} />
        <Note color={C.red} label="失效条件" text={sig.invalidation} />
        <Note color={C.sub} label="备选方案" text={sig.altPlan} />
        {sig.cappedNote ? <Note color={C.gold} label="风控" text={sig.cappedNote} /> : null}
      </div>
    </div>
  );
}

/* ---------- 主体 ---------- */
export default function App() {
  const [data, setData] = useState(INITIAL);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState(null);
  const [tf, setTf] = useState("4h");
  const [risk, setRisk] = useState("均衡");
  const [notifyOn, setNotifyOn] = useState(false);
  const [wsStatus, setWsStatus] = useState("connecting");

  const tfRef = useRef(tf), riskRef = useRef(risk), ndRef = useRef(null);
  const wsRef = useRef(null), busy = useRef(false);
  const notifyOnRef = useRef(false), prevSignalRef = useRef(null), firedKeysRef = useRef(new Set());

  useEffect(() => { tfRef.current = tf; riskRef.current = risk; }, [tf, risk]);

  const runNotifications = useCallback((out, price) => {
    if (!notifyOnRef.current) return;
    if (!supported() || Notification.permission !== "granted") return;
    const events = diffNotifications(prevSignalRef.current, out, price);
    for (const ev of events) {
      if (!firedKeysRef.current.has(ev.key)) { firedKeysRef.current.add(ev.key); fire(ev); }
    }
    prevSignalRef.current = out.signal;
    if (firedKeysRef.current.size > 300) firedKeysRef.current.clear();
  }, []);

  // REST 播种 / 重新播种 (K线 + 多所多空比 + 资金费率)
  const seed = useCallback(async () => {
    if (busy.current) return;
    busy.current = true; setLoading(true); setError("");
    try {
      const nd = await fetchAll(tf);
      ndRef.current = nd;
      const out = analyze(nd, tf, risk);
      setData(out); setUpdated(new Date());
      runNotifications(out, out.price);
    } catch (e) {
      setError((e && e.message) || "刷新失败");
    } finally { busy.current = false; setLoading(false); }
  }, [tf, risk, runNotifications]);

  // WS 实时叠加 (价格/盘口/资金/主动成交) → 即时重算
  const applyLive = useCallback((state) => {
    const base = ndRef.current;
    if (!base) return;
    const price = state.price || base.ticker.last;
    if (!price) return;
    const merged = {
      ticker: {
        ...base.ticker, last: price,
        high: state.high24h || base.ticker.high, low: state.low24h || base.ticker.low,
        change: state.change24h || base.ticker.change, vol: state.vol || base.ticker.vol,
        volVal: state.volVal || base.ticker.volVal, oi: state.oi || base.ticker.oi,
        bid: state.bid || base.ticker.bid, ask: state.ask || base.ticker.ask, t: Date.now(),
      },
      candles: liveCandles(base.candles, price),
      book: (state.book && state.book.bids.length && state.book.asks.length) ? state.book : base.book,
      derivs: { funding: state.funding || base.derivs.funding, lsSources: base.derivs.lsSources, taker: state.taker || base.derivs.taker },
    };
    const out = analyze(merged, tfRef.current, riskRef.current);
    setData(out); setUpdated(new Date());
    runNotifications(out, price);
  }, [runNotifications]);

  useEffect(() => { seed(); }, [seed]);                                  // 挂载 + 级别/风险变化
  useEffect(() => { const id = setInterval(seed, 60000); return () => clearInterval(id); }, [seed]); // 60s 滚动 K线/比率
  useEffect(() => {                                                       // WS 创建一次
    const ws = createBybitWS({ onStatus: setWsStatus, onState: applyLive });
    wsRef.current = ws;
    return () => ws.close();
  }, [applyLive]);
  useEffect(() => {                                                       // WS 未连通时 5s REST 兜底
    if (wsStatus === "open") return;
    const id = setInterval(seed, 5000);
    return () => clearInterval(id);
  }, [wsStatus, seed]);

  async function toggleNotify() {
    if (notifyOn) { setNotifyOn(false); notifyOnRef.current = false; return; }
    if (!supported()) { setError("当前环境不支持本地通知"); return; }
    const perm = await requestPermission();
    if (perm !== "granted") { setError("通知权限未授予, 请在浏览器/系统设置中允许"); return; }
    prevSignalRef.current = null; firedKeysRef.current = new Set();
    setNotifyOn(true); notifyOnRef.current = true;
  }

  const up = data.change24h >= 0;
  const sparkUp = data.spark && data.spark.length > 1 && data.spark[data.spark.length - 1] >= data.spark[0];
  const imb = data.book ? data.book.imbalance : 1;
  const btn = (active) => ({ padding: "5px 11px", fontSize: 12.5, borderRadius: 7, cursor: "pointer", border: `1px solid ${active ? C.gold : C.border}`, background: active ? "rgba(240,185,11,0.12)" : "transparent", color: active ? C.gold : C.sub, fontWeight: 600 });

  return (
    <div style={{ background: `radial-gradient(900px 500px at 80% -10%, #131A2A, ${C.bg})`, minHeight: "100vh", padding: 16, color: C.txt, fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif" }}>
      <div style={{ maxWidth: 940, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14, paddingBottom: "env(safe-area-inset-bottom)" }}>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: "rgba(240,185,11,0.12)", border: `1px solid ${C.gold}55`, display: "flex", alignItems: "center", justifyContent: "center" }}><Activity size={20} color={C.gold} /></div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 17, fontWeight: 800 }}>BTCUSDT 永续</span><WsPill status={wsStatus} />
              </div>
              <div style={{ fontSize: 11.5, color: C.faint, marginTop: 1 }}>Bybit 推送 · Binance 多空交叉验证</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 14 }}>
            <div style={{ minWidth: 110 }}><Spark data={data.spark} up={sparkUp} /></div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 26, fontWeight: 800, fontFamily: "ui-monospace, Menlo, monospace", lineHeight: 1.1 }}>{fmt(data.price)}</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: up ? C.green : C.red, fontFamily: "ui-monospace, monospace" }}>
                {up ? "▲" : "▼"} {Math.abs(data.change24h).toFixed(2)}%
                <span style={{ color: C.faint, fontWeight: 400, marginLeft: 8 }}>H {fmt(data.high24h)} · L {fmt(data.low24h)}</span>
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, background: C.panel, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 16px" }}>
          <Group label="级别">{["15m", "1h", "4h"].map((x) => <button key={x} style={btn(tf === x)} onClick={() => setTf(x)}>{x}</button>)}</Group>
          <Group label="风险">{["保守", "均衡", "进取"].map((x) => <button key={x} style={btn(risk === x)} onClick={() => setRisk(x)}>{x}</button>)}</Group>
          <button onClick={toggleNotify} style={{ ...btn(notifyOn), display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Bell size={13} />{notifyOn ? "通知 开" : "通知 关"}
          </button>
          <div style={{ flex: 1 }} />
          <button onClick={seed} disabled={loading} style={{ display: "flex", alignItems: "center", gap: 7, padding: "8px 18px", borderRadius: 9, border: "none", cursor: loading ? "wait" : "pointer", fontWeight: 800, fontSize: 13.5, background: loading ? C.goldD : C.gold, color: "#1A1205", boxShadow: `0 6px 18px -8px ${C.gold}` }}>
            <RefreshCw size={15} style={{ animation: loading ? "spin 0.9s linear infinite" : "none" }} />{loading ? "刷新中…" : "刷新"}
          </button>
        </div>

        {error ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, background: "rgba(246,70,93,0.10)", border: `1px solid ${C.red}55`, borderRadius: 10, padding: "10px 14px", color: C.red, fontSize: 13 }}>
            <AlertTriangle size={15} /> {error}
          </div>
        ) : null}

        <SignalCard data={data} />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
          <Panel icon={BarChart3} title="量能 VOLUME" accent={C.blue}>
            <KV k="24h 成交" v={`${fmt(data.volume.v24hBtc)} BTC`} />
            <KV k="成交额" v={`$${data.volume.v24hUsd}`} />
            <KV k="未平仓 OI" v={`${fmt(data.volume.oiBtc)} BTC`} />
            <div style={{ fontSize: 11.5, color: C.faint, lineHeight: 1.5, marginTop: 2 }}>{data.volume.note}</div>
          </Panel>

          <Panel icon={Percent} title="资金费率 FUNDING" accent={C.gold}>
            {data.funding ? (<>
              <KV k="当期 (8h)" v={pctStr(data.funding.ratePct)} vc={data.funding.ratePct >= 0 ? C.red : C.green} />
              <KV k="年化" v={pctStr(data.funding.annPct)} vc={data.funding.annPct >= 0 ? C.red : C.green} />
              <KV k="下次结算" v={data.funding.nextIn} />
              <div style={{ fontSize: 11, color: C.faint, lineHeight: 1.5, marginTop: 2 }}>{data.funding.bias} · 正费率=多头付费给空头</div>
            </>) : <div style={{ fontSize: 12, color: C.faint }}>该数据源暂不可用 (已降级)</div>}
          </Panel>

          <Panel icon={Scale} title="多空比 L/S 交叉验证" accent={C.blue}>
            {data.ls.sources.length ? data.ls.sources.map((s) => (
              <KV key={s.name} k={s.name} v={`${s.longPct}/${s.shortPct} · ${s.ratio}`} vc={s.ratio >= 1 ? C.green : C.red} />
            )) : <KV k="盘口多空(代理)" v={`${data.ls.consensusLongPct}/${data.ls.consensusShortPct}`} />}
            <div style={{ borderTop: `1px dashed ${C.border}`, margin: "2px 0" }} />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 12.5, color: C.sub }}>共识比值</span>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {data.ls.sources.length >= 2 ? <Badge text={data.ls.agreement} color={agreeColor(data.ls.agreement)} /> : null}
                <span style={{ fontSize: 13.5, fontWeight: 700, color: data.ls.ratio >= 1 ? C.green : C.red, fontFamily: "ui-monospace, monospace" }}>{data.ls.ratio}</span>
              </span>
            </div>
            <Bar ratio={data.ls.ratio} />
            {data.taker ? <KV k="主动买盘" v={`${data.taker.buyPct}%`} vc={data.taker.buyPct >= 50 ? C.green : C.red} /> : null}
            <div style={{ fontSize: 11, color: C.faint, lineHeight: 1.5, marginTop: 2 }}>{data.ls.bias} · {data.ls.source === "account" ? "真实账户比" : "盘口代理"}</div>
          </Panel>

          <Panel icon={Waves} title="流动性 LIQUIDITY" accent={C.blue}>
            <KV k="买一卖一点差" v={fmt(data.book.spread)} />
            <KV k="近端深度" v={`${(data.book.bidBtc + data.book.askBtc).toFixed(1)} BTC`} />
            <KV k="盘口失衡" v={imb.toFixed(2)} vc={imb >= 1 ? C.green : C.red} />
            <div style={{ fontSize: 11.5, color: C.faint, lineHeight: 1.5, marginTop: 2 }}>{data.book.liquidity}</div>
          </Panel>

          <Panel icon={Layers} title="支撑 / 压力" accent={C.green}>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {data.resistance.map((r, i) => <Level key={"r" + i} color={C.red} tag={`R${data.resistance.length - i}`} v={r} />)}
              <div style={{ borderTop: `1px dashed ${C.border}`, margin: "2px 0" }} />
              {data.support.map((s, i) => <Level key={"s" + i} color={C.green} tag={`S${i + 1}`} v={s} />)}
            </div>
          </Panel>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", fontSize: 12, color: C.faint }}>
          <span><span style={{ color: C.sub }}>状态:</span> {data.regime} · <span style={{ color: C.sub }}>趋势:</span> {data.trend}</span>
          <span>{updated ? `更新于 ${updated.toLocaleTimeString("zh-CN")}` : "加载中…"}</span>
        </div>

        <div style={{ display: "flex", gap: 9, alignItems: "flex-start", background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: "11px 14px" }}>
          <ShieldAlert size={15} color={C.gold} style={{ flexShrink: 0, marginTop: 1 }} />
          <span style={{ fontSize: 11.5, color: C.sub, lineHeight: 1.55 }}>
            价格/盘口来自 Bybit WebSocket 实时推送, 多空比由 Bybit + Binance 交叉验证。本工具为算法分析与可视化, 所有信号为客观推演, <b style={{ color: C.txt }}>非投资建议</b>。合约具高杠杆<b style={{ color: C.red }}>爆仓风险</b>, 请独立决策、严格风控。
          </span>
        </div>
      </div>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}@keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
        select option{background:${C.panel};color:${C.txt}} *{-webkit-tap-highlight-color:transparent}
        button:active{transform:scale(.97)}`}</style>
    </div>
  );
}
