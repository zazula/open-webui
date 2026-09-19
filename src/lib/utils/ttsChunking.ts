export const TTS_STREAM_FALLBACK_CHUNK_LENGTH = 120;

type TTSOffsetState = {
	ttsOffset?: number;
};

const isBoundary = (character: string, splitOn: string) => {
	if (splitOn === 'paragraphs') {
		return character === '\n';
	}

	return (
		splitOn === 'punctuation' &&
		(character === '.' ||
			character === '!' ||
			character === '?' ||
			character === '…' ||
			character === '\n')
	);
};

/** Return one new TTS chunk from cumulative streamed text without advancing on a short partial. */
export const getReadySpeechChunk = (
	text: string,
	message: TTSOffsetState,
	splitOn = 'punctuation',
	isFinal = false
) => {
	if (!text) {
		return '';
	}

	if (typeof message.ttsOffset !== 'number' || Number.isNaN(message.ttsOffset)) {
		message.ttsOffset = 0;
	}

	if (message.ttsOffset >= text.length) {
		return '';
	}

	const start = message.ttsOffset;
	let nextOffset = -1;

	for (let idx = start; idx < text.length; idx += 1) {
		if (isBoundary(text[idx], splitOn)) {
			nextOffset = idx + 1;
			break;
		}
	}

	if (nextOffset === -1) {
		if (isFinal) {
			nextOffset = text.length;
		} else if (text.length - start >= TTS_STREAM_FALLBACK_CHUNK_LENGTH) {
			nextOffset = Math.min(text.length, start + TTS_STREAM_FALLBACK_CHUNK_LENGTH);

			for (let idx = nextOffset - 1; idx > start; idx -= 1) {
				if (/\s/u.test(text[idx])) {
					nextOffset = idx + 1;
					while (nextOffset < text.length && /\s/u.test(text[nextOffset])) {
						nextOffset += 1;
					}
					break;
				}
			}
		} else {
			return '';
		}
	}

	const chunk = text.slice(start, nextOffset).trim();
	message.ttsOffset = nextOffset;
	return chunk;
};
