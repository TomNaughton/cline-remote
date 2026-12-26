import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@cline-remote/protocol": fileURLToPath(
				new URL("./packages/protocol/src/index.ts", import.meta.url),
			),
		},
	},
	test: {
		environment: "node",
		include: [
			"packages/*/src/**/*.test.ts",
			"apps/server/{src,test}/**/*.test.ts",
			"apps/web/src/**/*.test.ts",
			"scripts/**/*.test.ts",
		],
		testTimeout: 15_000,
	},
});
