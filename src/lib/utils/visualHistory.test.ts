import { describe, expect, it } from 'vitest';
import { collectVisualHistory } from './visualHistory';

const content = JSON.stringify([{ type: 'preview', text: '# Slide' }]);

describe('visual history', () => {
	it('uses only the active branch, excludes user records, and tolerates cycles', () => {
		const messages = {
			u: { id: 'u', role: 'user', parentId: null, content },
			a: { id: 'a', role: 'assistant', parentId: 'u', content },
			b: { id: 'b', role: 'assistant', parentId: 'u', content },
			c: { id: 'c', role: 'assistant', parentId: 'a', content }
		};

		expect(collectVisualHistory({ currentId: 'c', messages }).map((slide) => slide.id)).toEqual([
			'a:0',
			'c:0'
		]);

		messages.u.parentId = 'c' as any;
		expect(collectVisualHistory({ currentId: 'c', messages })).toHaveLength(2);
	});

	it('handles missing history and absent parent references', () => {
		expect(collectVisualHistory(null)).toEqual([]);
		expect(collectVisualHistory({ currentId: 'missing', messages: {} })).toEqual([]);
	});

	it('prefers structured output and falls back to content', () => {
		const message = {
			id: 'a',
			role: 'assistant',
			content,
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'ordinary' }] }]
		};

		expect(collectVisualHistory({ currentId: 'a', messages: { a: message } })).toHaveLength(1);
	});
});
