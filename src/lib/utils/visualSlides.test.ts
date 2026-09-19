import { describe, expect, it } from 'vitest';
import { extractVisualSlides, planVoiceProtocolContent } from './voiceProtocol';

describe('visual slide extraction', () => {
	const records = [
		{ type: 'voice', text: 'Ready.' },
		{ type: 'preview', format: 'html', title: 'Servers', text: '<h1>Two servers</h1>' },
		{ type: 'display', text: 'print("not spoken")' },
		{ type: 'preview', format: 'markdown', text: '# Results' }
	];

	it('keeps ordered previews separate from speech and written text', () => {
		expect(extractVisualSlides(JSON.stringify(records)).map((slide) => slide.title)).toEqual([
			'Servers',
			'Visual'
		]);
		expect(planVoiceProtocolContent(JSON.stringify(records)).voiceText).toBe('Ready.');
	});

	it('does not emit incomplete previews at any stream boundary', () => {
		const source = JSON.stringify(records);
		const end = source.indexOf('},', source.indexOf('preview')) + 1;

		for (let index = 0; index < end; index++) {
			expect(extractVisualSlides(source.slice(0, index))).toEqual([]);
		}
		expect(extractVisualSlides(source.slice(0, end))).toHaveLength(1);
	});

	it('supports fenced arrays, concatenated arrays, and response envelopes', () => {
		const one = JSON.stringify([records[1]]);
		expect(extractVisualSlides('```json\n' + one + '\n```')).toHaveLength(1);
		expect(extractVisualSlides(one + one)).toHaveLength(2);
		expect(
			extractVisualSlides([
				{ type: 'message', content: [{ type: 'output_text', text: one }] }
			] as any)
		).toHaveLength(1);
	});

	it('ignores plain text and supports standalone and legacy previews', () => {
		expect(extractVisualSlides('normal answer')).toEqual([]);
		expect(extractVisualSlides(JSON.stringify(records[1]))).toHaveLength(1);
		expect(extractVisualSlides([{ preview: '# Legacy' }])[0].text).toBe('# Legacy');
	});

	it('preserves escaped quotes and braces inside HTML', () => {
		const text = '<div title="}">[\\]</div>';
		expect(extractVisualSlides(JSON.stringify([{ type: 'preview', text }]))[0].text).toBe(text);
	});
});
