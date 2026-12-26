import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev server proxies `/api` and `/ws` to a locally running `apps/server` (`npm run dev:server`).
// Production: `vite build` emits `apps/web/dist`, which the server serves at `/`.
export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: {
			"@cline-remote/protocol": fileURLToPath(
				new URL("../../packages/protocol/src/index.ts", import.meta.url),
			),
		},
	},
	server: {
		port: 5173,
		proxy: {
			"/api": { target: "http://localhost:8080", changeOrigin: true },
			"/ws": { target: "ws://localhost:8080", ws: true },
		},
	},
	build: {
		outDir: "dist",
		emptyOutDir: true,
	},
});
