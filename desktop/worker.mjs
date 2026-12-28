// Rust owns stdin. Never pass credentials via argv or the Hub's environment.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const input = createInterface({ input: process.stdin });
const abort = new AbortController();
const send = (status, extra = {}) =>
	process.stdout.write(`@tray ${JSON.stringify({ status, ...extra })}\n`);
let close, running, pairing;
function stop() {
	abort.abort();
	if (close) void close().finally(() => process.exit());
	if (!running) process.exit();
}
input.on("close", stop);
process.stdout.on("error", () => process.exit(1));

async function website(c) {
	const { buildServer } = await import("./apps/server/dist/server.js");
	const { loadConfig } = await import("./apps/server/dist/config.js");
	const { openDatabase } = await import("./apps/server/dist/db/database.js");
	const { UsersRepo } = await import("./apps/server/dist/db/users-repo.js");
	const web = fileURLToPath(new URL("./apps/web/dist", import.meta.url));
	if (!existsSync(join(web, "index.html"))) throw Error("Missing web files");
	mkdirSync(c.data, { recursive: true });
	const db = openDatabase(join(c.data, "cline-remote.db"));
	const fresh = new UsersRepo(db).count() === 0;
	if (fresh && !c.password) throw Error("Set an admin password");
	const config = loadConfig({
		NODE_ENV: "production",
		HOST: c.host,
		PORT: c.port,
		CLINE_REMOTE_DATA_DIR: c.data,
		CLINE_REMOTE_WEB_DIST: web,
		CLINE_REMOTE_ADMIN_PASSWORD: fresh ? c.password : randomBytes(32).toString("hex"),
		CLINE_REMOTE_PUBLIC_URL: c.url,
		CLINE_REMOTE_TLS_CERT: c.cert,
		CLINE_REMOTE_TLS_KEY: c.key,
		CLINE_REMOTE_TRUST_PROXY: c.proxy ? "1" : "0",
		CLINE_REMOTE_LOG_LEVEL: "silent",
	});
	const server = await buildServer(config, { db });
	config.adminPassword = randomBytes(32).toString("hex");
	close = server.close;
	if (abort.signal.aborted) return stop();
	await server.app.listen({ host: config.host, port: config.port });
	// Inject locally into our own authenticated routes, never into a competing listener.
	pairing = async ({ password, name, id }) => {
		const login = await server.app.inject({
			method: "POST",
			url: "/api/auth/login",
			payload: { username: "admin", password },
		});
		if (login.statusCode !== 200) return send("Admin login failed");
		const cookie = String(login.headers["set-cookie"]).split(";")[0];
		const result = await server.app.inject({
			method: "POST",
			url: id
				? `/api/machines/${encodeURIComponent(id)}/rotate-token`
				: "/api/machines/pairing-token",
			headers: { cookie },
			payload: { name },
		});
		if (result.statusCode !== 200) return send("Pairing failed");
		const body = result.json();
		send("Paired", { token: body.token, id: id || body.machineId });
	};
	send("Running");
}

async function relay(c) {
	const target = new URL(c.address);
	if (
		target.username ||
		target.password ||
		!(
			target.protocol === "https:" ||
			(target.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname))
		)
	)
		throw Error("Invalid server address");
	const { resolveAgentConfig } = await import("./packages/agent/dist/config.js");
	const { runAgent } = await import("./packages/agent/dist/index.js");
	// The Hub needs a working directory. Only session paths belong in the picker.
	mkdirSync(c.hubDir, { recursive: true });
	const config = resolveAgentConfig(
		["--server", c.address, "--token", c.token, "--name", c.name],
		{},
		{ cwd: () => c.hubDir },
	);
	await runAgent(
		{ ...config, workspaces: [] },
		{
			signal: abort.signal,
			onStatus(connected, code) {
				if (code === 4409) {
					send("Duplicate agent");
					abort.abort();
					return;
				}
				send(connected ? "Connected" : "Reconnecting");
			},
		},
	);
	process.exit();
}
function fail(error) {
	if (error.name === "HubUnavailableError") {
		send("Check Cline Hub and port");
		process.exitCode = 1;
		process.stdout.write("", () => process.exit(1));
		return;
	}
	if (!abort.signal.aborted)
		send(
			error.code === "EADDRINUSE"
				? "Port already in use"
				: error.exitCode === 4
					? "Pairing rejected"
					: error.exitCode === 3
						? "Protocol mismatch"
						: /password/i.test(error.message)
							? "Check admin password"
							: /workspace/i.test(error.message)
								? "Check workspace"
								: "Startup failed",
		);
	process.exitCode = 1;
	process.stdout.write("", () => process.exit(1));
}
input.on("line", (line) => {
	const c = JSON.parse(line);
	if (c.stop) return stop();
	if (c.pair && pairing) return void pairing(c).catch(fail);
	if (running) return;
	running = true;
	(c.website ? website(c) : relay(c)).catch(fail);
});
