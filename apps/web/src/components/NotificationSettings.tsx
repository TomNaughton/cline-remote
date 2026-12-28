import { useCallback, useEffect, useState } from "react";
import {
	type DevicePushStatus,
	disablePush,
	enablePush,
	getDevicePushStatus,
	setNotifyOnDone,
} from "../lib/push";
import { useAppStore } from "../lib/store";

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

/**
 * Device-level notification controls: enable Web Push for this browser, opt into
 * turn-completion notifications, and show why push is unavailable when it is.
 */
export function NotificationSettings() {
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const [status, setStatus] = useState<DevicePushStatus | undefined>(undefined);
	const [busy, setBusy] = useState(false);

	const refresh = useCallback(async () => {
		setStatus(await getDevicePushStatus());
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const handleEnable = async (enabled: boolean) => {
		setBusy(true);
		try {
			if (enabled) {
				await enablePush(status?.notifyOnDone ?? false);
				pushToast("info", "Notifications enabled on this device.");
			} else {
				await disablePush();
				pushToast("info", "Notifications disabled on this device.");
			}
			await refresh();
		} catch (error) {
			pushToast("error", errorMessage(error, "Unable to update notifications."));
		} finally {
			setBusy(false);
		}
	};

	const handleNotifyOnDone = async (next: boolean) => {
		setBusy(true);
		try {
			await setNotifyOnDone(next);
			setStatus((current) =>
				current !== undefined ? { ...current, notifyOnDone: next } : current,
			);
		} catch (error) {
			pushToast("error", errorMessage(error, "Unable to update the notification preference."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="space-y-4">
			{status === undefined ? (
				<p className="text-xs text-slate-500">Checking this device…</p>
			) : !status.supported ? (
				<p
					role="status"
					className="rounded-md border border-amber-800/70 bg-amber-950/50 px-3 py-2 text-xs text-amber-200"
				>
					{status.issue ?? "Push notifications are not supported on this device."}
				</p>
			) : (
				<>
					<label className="flex items-start gap-3">
						<input
							type="checkbox"
							checked={status.subscribed}
							disabled={busy}
							onChange={(event) => void handleEnable(event.target.checked)}
							className="mt-0.5 h-4 w-4 shrink-0 accent-mint-500 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5"
						/>
						<span className="text-sm text-slate-200">
							Notifications on this device
							<span className="mt-0.5 block text-xs font-normal text-slate-400">
								Get notified when a tool needs approval while this tab is in the background.
							</span>
						</span>
					</label>
					<label className={`flex items-start gap-3 ${status.subscribed ? "" : "opacity-60"}`}>
						<input
							type="checkbox"
							checked={status.notifyOnDone}
							disabled={busy || !status.subscribed}
							onChange={(event) => void handleNotifyOnDone(event.target.checked)}
							className="mt-0.5 h-4 w-4 shrink-0 accent-mint-500 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5"
						/>
						<span className="text-sm text-slate-200">
							Also notify when a turn finishes
							<span className="mt-0.5 block text-xs font-normal text-slate-400">
								Completed and failed turns notify only when the app is not focused.
							</span>
						</span>
					</label>
					<p className="text-[11px] text-slate-500">
						Notifications are delivered by the browser even when this tab is hidden. On iOS,
						notifications require the app to be installed to the Home Screen.
					</p>
				</>
			)}
		</div>
	);
}
