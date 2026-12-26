import { useAppStore } from "../lib/store";

interface BannerItem {
	tone: "warning" | "error" | "neutral";
	text: string;
}

const TONE_STYLES: Record<BannerItem["tone"], string> = {
	warning: "border-amber-700/60 bg-amber-950/70 text-amber-200",
	error: "border-red-900 bg-red-950/80 text-red-200",
	neutral: "border-slate-700 bg-slate-900 text-slate-300",
};

/** Connection / agent / hub health banners for the current socket + selected machine. */
export function ConnectionBanner() {
	const socketStatus = useAppStore((state) => state.socketStatus);
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
	const machine = useAppStore((state) =>
		state.machines.find((item) => item.id === state.selectedMachineId),
	);

	const banners: BannerItem[] = [];
	if (socketStatus === "reconnecting") {
		banners.push({ tone: "warning", text: "Reconnecting…" });
	}
	if (socketStatus === "closed") {
		banners.push({ tone: "error", text: "Disconnected — sign in again" });
	}
	if (selectedMachineId !== undefined && machine) {
		if (!machine.online) {
			banners.push({
				tone: "neutral",
				text: `Agent offline — start \`cline-remote-agent\` on ${machine.name}`,
			});
		} else if (!machine.hubHealthy) {
			banners.push({ tone: "warning", text: `Cline hub unhealthy on ${machine.name}` });
		}
	}
	if (banners.length === 0) return null;

	return (
		<div className="shrink-0">
			{banners.map((banner) => (
				<div
					key={banner.text}
					role="status"
					className={`border-b px-4 py-1.5 text-xs font-medium ${TONE_STYLES[banner.tone]}`}
				>
					{banner.text}
				</div>
			))}
		</div>
	);
}
