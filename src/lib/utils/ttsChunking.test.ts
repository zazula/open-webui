import { describe, expect, it } from 'vitest';

import { getReadySpeechChunk, TTS_STREAM_FALLBACK_CHUNK_LENGTH } from './ttsChunking';

describe('getReadySpeechChunk', () => {
	it('buffers a short partial without advancing the offset', () => {
		const message = { ttsOffset: 0 };

		expect(getReadySpeechChunk('A short partial', message)).toBe('');
		expect(message.ttsOffset).toBe(0);
	});

	it('emits a punctuation-complete sentence', () => {
		const message = { ttsOffset: 0 };

		expect(getReadySpeechChunk('This sentence is complete.', message)).toBe(
			'This sentence is complete.'
		);
		expect(message.ttsOffset).toBe('This sentence is complete.'.length);
	});

	it('emits long unpunctuated text at a word boundary', () => {
		const text = Array.from({ length: 40 }, (_, index) => `word${index}`).join(' ');
		const message = { ttsOffset: 0 };

		const chunk = getReadySpeechChunk(text, message);

		expect(text.length).toBeGreaterThan(TTS_STREAM_FALLBACK_CHUNK_LENGTH);
		expect(chunk.length).toBeLessThanOrEqual(TTS_STREAM_FALLBACK_CHUNK_LENGTH);
		expect(chunk).toMatch(/\w$/u);
		expect(text.slice(0, message.ttsOffset).trim()).toBe(chunk);
		expect(message.ttsOffset).toBeGreaterThan(0);
	});

	it('flushes a short remainder on final completion', () => {
		const text = 'Complete sentence. Short remainder';
		const message = { ttsOffset: 0 };

		expect(getReadySpeechChunk(text, message)).toBe('Complete sentence.');
		expect(getReadySpeechChunk(text, message, 'punctuation', true)).toBe('Short remainder');
		expect(message.ttsOffset).toBe(text.length);
	});

	it('returns nothing after all content has been consumed', () => {
		const text = 'Already complete.';
		const message = { ttsOffset: 0 };

		expect(getReadySpeechChunk(text, message)).toBe(text);
		expect(getReadySpeechChunk(text, message)).toBe('');
		expect(message.ttsOffset).toBe(text.length);
	});
});
