import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

async function main(): Promise<void> {
	const config = loadConfig(process.env);
	const built = await buildServer(config);

	await built.app.listen({ port: config.port, host: config.host });

	const scheme = config.tls ? "https" : "http";
	built.app.log.info(`listening on ${scheme}://${config.host}:${config.port}`);
	if (config.publicUrl) {
		built.app.log.info(`public URL: ${config.publicUrl}`);
	} else {
		built.app.log.info(
			`public URL not configured (CLINE_REMOTE_PUBLIC_URL); using ${scheme}://localhost:${config.port}`,
		);
	}
	if (config.adminPasswordGenerated) {
		built.app.log.warn(
			`generated admin password: ${config.adminPassword} (set CLINE_REMOTE_ADMIN_PASSWORD to choose your own)`,
		);
	}

	let shuttingDown = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (shuttingDown) return;
		shuttingDown = true;
		built.app.log.info(`received ${signal}; shutting down`);
		try {
			await built.close();
			process.exit(0);
		} catch (error) {
			built.app.log.error({ err: error }, "error during shutdown");
			process.exit(1);
		}
	};
	process.once("SIGINT", () => void shutdown("SIGINT"));
	process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
