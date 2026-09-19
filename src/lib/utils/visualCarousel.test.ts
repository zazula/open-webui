import { describe, expect, it } from 'vitest';
import {
	VISUAL_CAROUSEL_DEFAULT_HEIGHT,
	VISUAL_CAROUSEL_MIN_HEIGHT,
	clampVisualCarouselHeight,
	readVisualCarouselHeight,
	visualCarouselDocument
} from './visualCarousel';

describe('visual carousel layout', () => {
	it('clamps heights to a useful range', () => {
		expect(clampVisualCarouselHeight(0, 800)).toBe(VISUAL_CAROUSEL_MIN_HEIGHT);
		expect(clampVisualCarouselHeight(500, 800)).toBe(500);
		expect(clampVisualCarouselHeight(1000, 800)).toBe(640);
		expect(clampVisualCarouselHeight(Number.NaN, 800)).toBe(VISUAL_CAROUSEL_DEFAULT_HEIGHT);
	});

	it('keeps the minimum usable on short viewports', () => {
		expect(clampVisualCarouselHeight(180, 100)).toBe(VISUAL_CAROUSEL_MIN_HEIGHT);
	});

	it('reads a persisted height per chat and rejects invalid data', () => {
		const items = new Map([
			['visual-slide-size:chat-a', JSON.stringify({ height: 420 })],
			['visual-slide-size:chat-b', JSON.stringify({ height: 999 })],
			['visual-slide-size:invalid', '{broken']
		]);
		const storage = {
			getItem: (key: string) => items.get(key) ?? null
		} as Storage;

		expect(readVisualCarouselHeight('chat-a', storage, 800)).toBe(420);
		expect(readVisualCarouselHeight('chat-b', storage, 800)).toBe(640);
		expect(readVisualCarouselHeight('invalid', storage, 800)).toBe(VISUAL_CAROUSEL_DEFAULT_HEIGHT);
		expect(readVisualCarouselHeight('missing', storage, 800)).toBe(VISUAL_CAROUSEL_DEFAULT_HEIGHT);
	});
});

describe('visual carousel document', () => {
	it('defaults generated output to dark colors', () => {
		const document = visualCarouselDocument('<section>Graph</section>');

		expect(document).toContain('background:#111827');
		expect(document).toContain('color:#f3f4f6');
		expect(document).toContain('<section>Graph</section>');
	});

	it('retains the sandbox CSP', () => {
		expect(visualCarouselDocument('')).toContain("default-src 'none'");
	});
});
