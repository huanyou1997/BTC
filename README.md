# BTC永续 · 实时信号 PWA

BTCUSDT 永续合约的**纯规则**实时信号助手。**Bybit WebSocket 毫秒级推送** + **Binance 多空比交叉验证** + **本地通知**。浏览器直连交易所公开行情，前端确定性引擎计算 **量能 / 资金费率 / 多空比 / 主动成交 / 支撑压力 / 流动性**，给出带收益风险比、止盈止损、杠杆与仓位的可执行信号。无后端、无密钥、无模型调用。

> 仅为基于公开行情的算法分析与可视化，**非投资建议**。合约高杠杆有爆仓风险，请独立决策、严格风控。

---

## 三大实时能力

### ⚡ WebSocket 毫秒级推送
通过 Bybit 公共 WS（`tickers` / `orderbook.50` / `publicTrade`）实时接收价格、盘口增量、资金费率、持仓量与主动成交，本地维护盘口快照并节流（~180ms）回算，**信号随行情即时刷新**，无需轮询。断线指数退避并自动切换镜像域名重连；若 WS 连不上（地区限制等），**自动退回 5s REST 轮询**，应用不中断。K 线与多空比仍由 REST 每 60s 滚动播种以保证准确。

### 🔀 Binance 多空比交叉验证
多空账户比同时取 **Bybit**（`account-ratio`）与 **Binance**（全市场 + 大户持仓比），归一化后给出**共识比值**与**一致性判定**：
- `一致`（两所偏向接近）→ 正常计分；
- `略有分歧` → 信号权重 ×0.7；
- `分歧`（两所背道而驰）→ 权重 ×0.4（持仓信号此时不可靠，自动降权）。

单一交易所的散户多空比易失真，跨所共识更稳健。任一来源缺失自动降级（回退另一所或盘口代理）。

### 🔔 本地通知（观望/触发）
开启后，信号状态变化会推送系统通知：
- **新信号**（做空/做多）：含入场区、止损、止盈、信心、R/R；
- **进入入场区**：实时价进入挂单区间；
- **触及止损 / 止盈1 / 止盈2**；
- **转为观望**。

由 Service Worker 弹出（应用在后台也可见），同一事件去重不打扰。需在浏览器/系统授予通知权限。

---

## 信号引擎（确定性，可复现）
EMA 排列、线性回归动量、Kaufman 效率比（趋势/震荡判别）、Wilder RSI 与背离、ATR 波动；枢轴聚类 + 盘口流动性墙得出支撑/压力；**资金费率（逆向）、多空比共识（逆向、按一致性加权）、taker（动量）** 并入评分。收益比导向：区间中部自动「观望」，仅在边缘或趋势回踩给信号；R/R < 1.5 自动降级；杠杆按止损距离做爆仓安全帽。

---

## 本地运行
```bash
npm install
npm run dev          # http://localhost:5173
```
开发服务器已内置代理：`/api → Bybit`、`/mirror → bytick`、`/binance → fapi.binance.com`。

```bash
npm run build        # 产物 → dist/
npm run preview
```

---

## 部署

REST 行情存在跨域限制，用**同源反向代理**解决（仅配置级重写，非后端）。两个平台都已内置。

### Vercel（推荐）
推到 GitHub 后在 Vercel 导入，或目录内 `vercel`。`vercel.json` 已配 `/api` `/mirror` `/binance` 代理与 SPA。

### Netlify
连接仓库部署；`netlify.toml` 含构建、三个代理与 SPA 回退。或 `netlify deploy --prod --dir=dist`（纯拖拽 dist 不启用代理，需用仓库/CLI）。

---

## 安装到手机（PWA）
部署得到 https 网址后：
- **iOS Safari**：分享 → 添加到主屏幕。
- **安卓 Chrome**：菜单 → 添加到主屏幕 / 安装应用。

获得独立图标、全屏启动。**通知在已安装的 PWA 上体验最佳**（iOS 需 16.4+ 并已加桌面）。

---

## 跨域 / 地区说明（重要）
- 三类请求分别走 `/api`(Bybit)、`/binance`(Binance)、WS 直连 Bybit。
- **WebSocket** 由浏览器直连 `wss://stream.bybit.com`（不走 HTTP 代理）。若该地区被限，WS 会重连失败并自动退回 REST 轮询。
- **Binance** 在部分地区（如美国）受限。若 `/binance` 在你的**部署区域**取不到，多空比会自动退回「Bybit 单所 / 盘口代理」，核心信号不受影响。需要美国可用的 Binance 数据时，可让 `/binance` 指向一个非受限区域的自建代理（Cloudflare Worker 等）。
- 任一数据缺失都**静默降级**，绝不阻塞主信号。

---

## 自定义
- **标的**：`src/lib/api.js` 的 `SYMBOL`（Binance 同名 BTCUSDT）。
- **WS 节流 / 交易窗口**：`src/lib/ws.js` 的 `throttleMs` / `tradeWindowMs`。
- **交叉验证阈值 / 降权**：`src/lib/indicators.js` 多空比段（`spread` 阈值与 `dampen`）。
- **通知事件 / 文案**：`src/lib/notify.js` 的 `diffNotifications`。
- **信号权重 / 杠杆档**：`src/lib/indicators.js` 评分段与安全帽。
- **配色**：`src/App.jsx` 顶部 `C`。

---

## 目录结构
```
btc-perp-signal-pwa/
├─ index.html / package.json / vite.config.js
├─ vercel.json / netlify.toml            # 反向代理 + SPA
├─ public/  manifest.webmanifest, sw.js(含通知点击), 图标
└─ src/
   ├─ main.jsx                           # 挂载 + 注册 SW
   ├─ App.jsx                            # UI + WS/REST 编排 + 通知编排
   └─ lib/
      ├─ api.js                          # Bybit REST + 组装多所多空比
      ├─ binance.js                      # Binance 多空比 (交叉验证)
      ├─ ws.js                           # Bybit WebSocket (推送)
      ├─ notify.js                       # 通知引擎 (diff + fire)
      └─ indicators.js                   # 纯规则量化引擎
```

## 免责声明
本工具输出为客观算法推演，不构成任何投资建议。数字资产合约交易风险极高，可能导致本金全部损失。请自行判断并承担风险。
