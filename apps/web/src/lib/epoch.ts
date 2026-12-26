/**
 * Tracks the server's relay epoch carried on `welcome` frames.
 *
 * The server numbers `session.event` frames per session monotonically for the lifetime of its
 * process (the replay buffer clears on restart). When the epoch changes, cursors collected against
 * the previous server process are meaningless and must be dropped so fresh events are not mistaken
 * for already-seen ones.
 */
export interface EpochObservation {
	/** Epoch to keep tracking (unchanged when `incoming` is undefined). */
	epoch: string | undefined;
	/** True when the incoming epoch differs from a previously observed one. */
	changed: boolean;
}

export function observeEpoch(
	current: string | undefined,
	incoming: string | undefined,
): EpochObservation {
	if (incoming === undefined) return { epoch: current, changed: false };
	if (current !== undefined && current !== incoming) return { epoch: incoming, changed: true };
	return { epoch: incoming, changed: false };
}
