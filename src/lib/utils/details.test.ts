import { describe, expect, it } from 'vitest';

import { processDetails } from './index';

describe('processDetails', () => {
	it('strips completed reasoning details blocks', () => {
		expect(
			processDetails(
				'Before\n<details type="reasoning" done="true"><summary>Thought</summary>hidden</details>\nAfter'
			)
		).toBe('Before\n\nAfter');
	});

	it('strips streaming incomplete reasoning details blocks', () => {
		expect(
			processDetails(
				'Before\n<details type="reasoning" done="false"><summary>Thinking…</summary>\n[\n  {\n    "type": "reasoning",\n    "text": "still streaming"'
			)
		).toBe('Before');
	});

	it('preserves visible content before incomplete reasoning details', () => {
		expect(
			processDetails(
				'Visible answer\n\n<details type="reasoning" done="false"><summary>Thinking…</summary>\ninternal'
			)
		).toBe('Visible answer');
	});
});
