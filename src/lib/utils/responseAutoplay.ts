export type ResponseAutoplayState = {
	autoplayVoiceStreamingPending?: boolean;
	autoplayVoiceStreamingDeliveredText?: string;
	autoplayVoiceStreamingQueuedText?: string;
	autoplayVoiceStreamingDeliveredEntries?: string[];
	autoplayVoiceStreamingQueuedEntries?: string[];
};

export type ResponseAutoplayAttemptResult = {
	attempted: boolean;
	triggered: boolean;
};

export const runResponseAutoplayAttempt = async (
	state: ResponseAutoplayState,
	voiceText: string,
	trigger: (text: string) => Promise<boolean>
): Promise<ResponseAutoplayAttemptResult> => {
	const requestedText = voiceText.trim();
	if (!requestedText) {
		return {
			attempted: false,
			triggered: Boolean(state.autoplayVoiceStreamingDeliveredText)
		};
	}

	if (state.autoplayVoiceStreamingPending) {
		state.autoplayVoiceStreamingQueuedText = requestedText;
		return {
			attempted: false,
			triggered: Boolean(state.autoplayVoiceStreamingDeliveredText)
		};
	}

	state.autoplayVoiceStreamingPending = true;
	state.autoplayVoiceStreamingQueuedText = undefined;
	let attempted = false;
	let triggered = false;
	let targetText = requestedText;

	try {
		while (targetText) {
			const deliveredText = state.autoplayVoiceStreamingDeliveredText ?? '';
			if (targetText === deliveredText) {
				break;
			}

			// Completed structured voice entries are append-only. If an upstream rewrite
			// violates that contract, do not replay the full response and duplicate speech.
			if (deliveredText && !targetText.startsWith(deliveredText)) {
				break;
			}

			const pendingText = targetText.slice(deliveredText.length).trim();
			if (!pendingText) {
				break;
			}

			attempted = true;
			if (!(await trigger(pendingText))) {
				return {
					attempted,
					triggered: triggered || Boolean(state.autoplayVoiceStreamingDeliveredText)
				};
			}

			state.autoplayVoiceStreamingDeliveredText = targetText;
			triggered = true;

			const queuedText = state.autoplayVoiceStreamingQueuedText;
			state.autoplayVoiceStreamingQueuedText = undefined;
			if (!queuedText || queuedText === targetText) {
				break;
			}
			targetText = queuedText;
		}

		return {
			attempted,
			triggered: triggered || Boolean(state.autoplayVoiceStreamingDeliveredText)
		};
	} finally {
		state.autoplayVoiceStreamingPending = false;
	}
};

const hasEntryPrefix = (entries: string[], prefix: string[]) =>
	prefix.length <= entries.length && prefix.every((entry, index) => entries[index] === entry);

// Structured voice records are append-only, but their text can repeat. Track
// records rather than a joined string so repeated entries remain distinct and
// each complete record is emitted in order as soon as its JSON closes.
export const runResponseAutoplayEntryAttempt = async (
	state: ResponseAutoplayState,
	voiceEntries: string[],
	trigger: (text: string) => Promise<boolean>
): Promise<ResponseAutoplayAttemptResult> => {
	const requestedEntries = voiceEntries.map((entry) => entry.trim()).filter(Boolean);
	if (!requestedEntries.length) {
		return {
			attempted: false,
			triggered: Boolean(state.autoplayVoiceStreamingDeliveredEntries?.length)
		};
	}

	if (state.autoplayVoiceStreamingPending) {
		state.autoplayVoiceStreamingQueuedEntries = requestedEntries;
		return {
			attempted: false,
			triggered: Boolean(state.autoplayVoiceStreamingDeliveredEntries?.length)
		};
	}

	state.autoplayVoiceStreamingPending = true;
	state.autoplayVoiceStreamingQueuedEntries = undefined;
	let attempted = false;
	let triggered = false;
	let targetEntries = requestedEntries;

	try {
		while (targetEntries.length) {
			const deliveredEntries = state.autoplayVoiceStreamingDeliveredEntries ?? [];
			if (!hasEntryPrefix(targetEntries, deliveredEntries)) {
				break;
			}

			const pendingEntries = targetEntries.slice(deliveredEntries.length);
			if (!pendingEntries.length) {
				break;
			}

			for (const entry of pendingEntries) {
				attempted = true;
				if (!(await trigger(entry))) {
					return {
						attempted,
						triggered: triggered || Boolean(state.autoplayVoiceStreamingDeliveredEntries?.length)
					};
				}

				state.autoplayVoiceStreamingDeliveredEntries = [
					...(state.autoplayVoiceStreamingDeliveredEntries ?? []),
					entry
				];
				triggered = true;
			}

			const queuedEntries = state.autoplayVoiceStreamingQueuedEntries;
			state.autoplayVoiceStreamingQueuedEntries = undefined;
			if (!queuedEntries || hasEntryPrefix(targetEntries, queuedEntries)) {
				break;
			}
			targetEntries = queuedEntries;
		}

		return {
			attempted,
			triggered: triggered || Boolean(state.autoplayVoiceStreamingDeliveredEntries?.length)
		};
	} finally {
		state.autoplayVoiceStreamingPending = false;
	}
};
