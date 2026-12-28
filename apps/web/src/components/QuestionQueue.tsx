import { useEffect, useState } from "react";
import { useAppStore } from "../lib/store";
import { QuestionModal } from "./QuestionModal";

/**
 * Renders the current pending `ask_question` request (first pending unless navigated) and a
 * "N waiting" header badge when several are queued. Responding removes the entry so the next
 * one shows.
 */
export function QuestionQueue() {
	const questions = useAppStore((state) => state.questions);
	const [index, setIndex] = useState(0);

	const count = questions.length;
	useEffect(() => {
		if (count === 0) {
			setIndex(0);
			return;
		}
		if (index > count - 1) setIndex(count - 1);
	}, [count, index]);

	if (count === 0) return null;
	const safeIndex = Math.min(index, count - 1);
	const question = questions[safeIndex];
	if (!question) return null;

	return (
		<>
			{count > 1 && (
				<div
					role="status"
					className="pointer-events-none fixed left-1/2 top-14 z-[55] -translate-x-1/2 rounded-full border border-mint-700/70 bg-mint-950/95 px-3 py-1 text-xs font-semibold text-mint-200 shadow-lg"
				>
					{count} questions waiting
				</div>
			)}
			<QuestionModal
				key={question.questionId}
				machineId={question.machineId}
				questionId={question.questionId}
				sessionId={question.sessionId}
				question={question.question}
				options={question.options}
				expiresAt={question.expiresAt}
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
