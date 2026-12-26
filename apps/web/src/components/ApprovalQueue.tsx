import { useEffect, useState } from "react";
import { useAppStore } from "../lib/store";
import { ApprovalModal } from "./ApprovalModal";

/**
 * Renders the current pending approval (first pending unless navigated) and a "N waiting"
 * header badge when several are queued. Responding removes the entry so the next one shows.
 */
export function ApprovalQueue() {
	const approvals = useAppStore((state) => state.approvals);
	const [index, setIndex] = useState(0);

	const count = approvals.length;
	useEffect(() => {
		if (count === 0) {
			setIndex(0);
			return;
		}
		if (index > count - 1) setIndex(count - 1);
	}, [count, index]);

	if (count === 0) return null;
	const safeIndex = Math.min(index, count - 1);
	const approval = approvals[safeIndex];
	if (!approval) return null;

	return (
		<>
			{count > 1 && (
				<div
					role="status"
					className="pointer-events-none fixed left-1/2 top-14 z-[55] -translate-x-1/2 rounded-full border border-amber-700/70 bg-amber-950/95 px-3 py-1 text-xs font-semibold text-amber-200 shadow-lg"
				>
					{count} waiting
				</div>
			)}
			<ApprovalModal
				key={approval.approvalId}
				machineId={approval.machineId}
				approvalId={approval.approvalId}
				sessionId={approval.sessionId}
				request={approval.request}
				expiresAt={approval.expiresAt}
				{...(count > 1
					? {
							position: { index: safeIndex, total: count },
							onPrev: () => setIndex((safeIndex - 1 + count) % count),
							onNext: () => setIndex((safeIndex + 1) % count),
						}
					: {})}
			/>
		</>
	);
}
