import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const tmp = mkdtempSync(join(tmpdir(), "tray test "));
const source = fileURLToPath(new URL("./dist/", import.meta.url));
const controller = process.argv.includes("--controller");
function controllerRunning() {
	return (
		execFileSync(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"if(Get-Process -Name cline-remote -ErrorAction SilentlyContinue){'running'}",
			],
			{ windowsHide: true, encoding: "utf8" },
		).trim() === "running"
	);
}
const standalone = process.argv.includes("--standalone");
const root = standalone ? join(tmp, "Program Files") : source;
if (standalone) {
	for (const name of ["runtime", "cline.ico", "cline-remote.exe"])
		cpSync(join(source, name), join(root, name), { recursive: true });
}
const dir = join(root, "runtime");
const port = String(42000 + Math.floor(Math.random() * 8000));
const password = randomUUID(),
	url = `http://127.0.0.1:${port}`;
const workers = [];
function worker(config) {
	const child = spawn(join(dir, "node.exe"), [join(dir, "worker.mjs")], {
		env: {
			...process.env,
			CLINE_DATA_DIR: join(tmp, "profile"),
			CLINE_HUB_PORT: String(Number(port) + 5000),
		},
		cwd: tmp,
		windowsHide: true,
	});
	workers.push(child);
	child.stderr.pipe(process.stderr);
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const send = (o) => child.stdin.write(`${JSON.stringify(o)}\n`);
	send(config);
	return {
		send,
		async next(status) {
			while (true) {
				const { value: line, done } = await lines.next();
				if (done) break;
				if (!line.startsWith("@tray ")) continue;
				const event = JSON.parse(line.slice(6));
				console.log(event.status);
				assert.equal(event.status, status);
				return event;
			}
			throw Error("worker exited");
		},
		async stop() {
			send({ stop: true });
			await new Promise((r) => child.once("exit", r));
		},
	};
}
const timeout = setTimeout(() => {
	for (const w of workers) w.kill();
	process.exit(1);
}, 120000);
try {
	const site = {
		website: true,
		host: "127.0.0.1",
		port,
		password,
		data: join(tmp, "Cline Remote", "website"),
	};
	let server = worker(site);
	await server.next("Running");
	assert.match(await (await fetch(url)).text(), /assets\//);
	const conflict = worker({ ...site, data: join(tmp, "competing site") });
	await conflict.next("Port already in use");
	server.send({ pair: true, name: "Rejected", password: randomUUID() });
	await server.next("Admin login failed");
	server.send({ pair: true, name: "Test", password });
	const { token } = await server.next("Paired");
	assert(token.startsWith("crp_"));
	await server.stop();
	server = worker({ ...site, password: "" });
	await server.next("Running");
	const login = await fetch(`${url}/api/auth/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ username: "admin", password }),
	});
	assert.equal(login.status, 200);
	const { user } = await login.json();
	const cookie = login.headers.get("set-cookie").split(";")[0];
	const changed = randomUUID();
	const reset = await fetch(`${url}/api/users/${user.id}`, {
		method: "PATCH",
		headers: { cookie, "Content-Type": "application/json" },
		body: JSON.stringify({ password: changed }),
	});
	assert.equal(reset.status, 200);
	await server.stop();
	server = worker({ ...site, password: "" });
	await server.next("Running");
	for (const [body, expected] of [
		[{ password }, 401],
		[{ username: "admin", password }, 401],
		[{ username: "admin", password: changed }, 200],
	]) {
		const r = await fetch(`${url}/api/auth/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		assert.equal(r.status, expected);
	}
	console.log("Old and legacy passwords rejected after restart");
	if (process.argv.includes("--hub")) {
		const agent = worker({ token, address: url, name: "Test", hubDir: join(tmp, "hub") });
		await agent.next("Connected");
		assert.equal((await (await fetch(`${url}/healthz`)).json()).machinesOnline, 1);
		await agent.stop();
		const second = worker({ token, address: url, name: "Test", hubDir: join(tmp, "hub") });
		await second.next("Connected");
		await second.stop();
	}
	await server.stop();
	if (controller && controllerRunning()) {
		console.log("SKIP controller tests while a desktop instance is running");
	} else if (controller) {
		const exe = join(dir, "..", "cline-remote.exe");
		const opts = {
			cwd: tmp,
			windowsHide: true,
			env: { ...process.env, LOCALAPPDATA: tmp, APPDATA: tmp },
		};
		writeFileSync(
			join(tmp, "Cline Remote", "settings.json"),
			JSON.stringify({
				auto: [false, true, false],
				enabled: [true, false],
				host: site.host,
				port,
				url: "",
				cert: "",
				key: "",
				proxy: false,
				name: "test",
				remote: "",
				secret: "",
				id: "",
			}),
		);
		const app = spawn(exe, ["--signin"], opts);
		workers.push(app);
		for (let i = 0; i < 40; i++) {
			await new Promise((r) => setTimeout(r, 250));
			assert.equal(app.exitCode, null);
			if (await fetch(`${url}/healthz`).catch(() => null)) break;
		}
		try {
			assert.equal((await fetch(url)).status, 200);
			execFileSync(exe, ["--signin"], { ...opts, timeout: 5000 });
			assert.equal((await fetch(url)).status, 200);
		} finally {
			assert.equal(app.exitCode, null);
			execFileSync(exe, ["--shutdown"], { ...opts, timeout: 15000 });
			if (app.exitCode === null) await new Promise((r) => app.once("exit", r));
		}
		assert.equal(app.exitCode, 0);
		console.log("Controller startup, duplicate launch and shutdown passed");
	}
	console.log("PASS");
} finally {
	clearTimeout(timeout);
	for (const w of workers) if (w.exitCode === null) w.kill();
	// Only the Hub created in this test's unique profile belongs to the test.
	const record = join(tmp, "profile", "locks", "hub", "production.json");
	if (existsSync(record)) {
		const { pid, port: hubPort } = JSON.parse(readFileSync(record, "utf8"));
		assert.equal(hubPort, Number(port) + 5000);
		assert(Number.isSafeInteger(pid) && pid > 0);
		execFileSync(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:TEST_HUB); if ($p -and $p.ExecutablePath -eq $env:TEST_NODE -and $p.CommandLine.Contains($env:TEST_WORKSPACE)) { Stop-Process -Id $p.ProcessId -ErrorAction Stop; Wait-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; exit 0 } else { exit 1 }",
			],
			{
				windowsHide: true,
				env: {
					...process.env,
					TEST_HUB: String(pid),
					TEST_NODE: join(dir, "node.exe"),
					TEST_WORKSPACE: tmp,
				},
			},
		);
	}
	for (let i = 0; i < 10; i++) {
		try {
			rmSync(tmp, { recursive: true, force: true });
			break;
		} catch (error) {
			if (i === 9) {
				console.error(error);
				process.exitCode = 1;
			}
			await new Promise((r) => setTimeout(r, 500));
		}
	}
}
