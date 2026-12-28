import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, HttpError } from "../api/http";
import { useAppStore } from "../lib/store";

function loginErrorMessage(error: unknown): string {
	if (error instanceof HttpError) {
		if (error.status === 401) return "Incorrect username or password";
		if (error.status === 429) {
			return error.retryAfterSec !== undefined
				? `Too many attempts — try again in ${error.retryAfterSec}s`
				: error.message;
		}
		return error.message;
	}
	return "Unable to reach the server.";
}

export function LoginView() {
	const login = useAppStore((state) => state.actions.login);
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | undefined>(undefined);
	const [pending, setPending] = useState(false);
	const userRef = useRef<HTMLInputElement>(null);
	const passwordRef = useRef<HTMLInputElement>(null);

	// Single-user bootstrap installs prefill `admin` and focus the password field.
	useEffect(() => {
		let cancelled = false;
		api.authMode().then(
			(mode) => {
				if (cancelled) return;
				if (mode.bootstrap) {
					setUsername("admin");
					passwordRef.current?.focus();
				} else {
					userRef.current?.focus();
				}
			},
			() => {
				if (!cancelled) userRef.current?.focus();
			},
		);
		return () => {
			cancelled = true;
		};
	}, []);

	const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const trimmedUsername = username.trim();
		if (pending || trimmedUsername.length === 0 || password.length === 0) return;
		setPending(true);
		setError(undefined);
		try {
			await login(trimmedUsername, password);
		} catch (err) {
			setError(loginErrorMessage(err));
			setPending(false);
		}
	};

	return (
		<main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
			<form
				onSubmit={onSubmit}
				className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
			>
				<div className="mb-6">
					<h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight">
						<img src="/icon.svg" alt="" width="28" height="28" />
						Cline Remote
					</h1>
					<p className="mt-1 text-sm text-slate-400">Sign in to control your Cline sessions.</p>
				</div>
				<label htmlFor="login-username" className="block text-sm font-medium text-slate-300">
					Username
				</label>
				<input
					id="login-username"
					ref={userRef}
					type="text"
					autoComplete="username"
					autoCapitalize="none"
					spellCheck={false}
					value={username}
					onChange={(event) => setUsername(event.target.value)}
					disabled={pending}
					placeholder="admin"
					className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
				/>
				<label htmlFor="login-password" className="mt-4 block text-sm font-medium text-slate-300">
					Password
				</label>
				<input
					id="login-password"
					ref={passwordRef}
					type="password"
					autoComplete="current-password"
					value={password}
					onChange={(event) => setPassword(event.target.value)}
					disabled={pending}
					className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
				/>
				{error !== undefined && (
					<p
						role="alert"
						className="mt-3 rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
					>
						{error}
					</p>
				)}
				<button
					type="submit"
					disabled={pending || username.trim().length === 0 || password.length === 0}
					className="mt-5 w-full rounded-lg bg-mint-400 px-3 py-2 text-sm font-semibold text-on-mint transition hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
				>
					{pending ? "Signing in…" : "Sign in"}
				</button>
			</form>
		</main>
	);
}
