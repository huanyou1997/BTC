import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base './' 让构建产物用相对路径。dev 代理把 /api、/mirror、/binance
// 转发到对应交易所, 规避浏览器跨域。
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    proxy: {
      "/mirror": { target: "https://api.bytick.com", changeOrigin: true, secure: true, rewrite: (p) => p.replace(/^\/mirror/, "") },
      "/binance": { target: "https://fapi.binance.com", changeOrigin: true, secure: true, rewrite: (p) => p.replace(/^\/binance/, "") },
      "/api": { target: "https://api.bybit.com", changeOrigin: true, secure: true, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
});
