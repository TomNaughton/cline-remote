import { useEffect } from "react";
import { AppShell } from "./components/AppShell";
import { LoginView } from "./components/LoginView";
import { useAppStore } from "./lib/store";

export function App() {
	const authStatus = useAppStore((state) => state.auth.status);
	const boot = useAppStore((state) => state.actions.boot);

	useEffect(() => {
		void boot();
	}, [boot]);

	if (authStatus === "unknown") {
		return (
			<main className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
				Loading…
			</main>
		);
	}
	if (authStatus === "anon") return <LoginView />;
	return <AppShell />;
}
