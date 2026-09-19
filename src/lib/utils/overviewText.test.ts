import { describe, expect, it } from 'vitest';

import { getDisplayableVoiceProtocolText } from './voiceProtocol';
import { getOverviewMessageText } from './overviewText';

describe('voice protocol legacy array parts', () => {
	it('extracts legacy display entries from structured arrays', () => {
		const content = JSON.stringify([
			{ reasoning: 'internal note' },
			{ voice: 'Short spoken update.' },
			{ display: 'Visible activity update.' }
		]);

		expect(getDisplayableVoiceProtocolText(content, 'display')).toBe('Visible activity update.');
	});
});

describe('getOverviewMessageText', () => {
	it('prefers assistant output text over serialized tool-call details', () => {
		const message = {
			content:
				'<details type="tool_calls" done="true"><summary>Tool Executed</summary>raw</details>',
			output: [
				{
					type: 'function_call',
					content: []
				},
				{
					type: 'message',
					content: [
						{
							type: 'output_text',
							text: 'Let me grab the remaining benchmark details.'
						}
					]
				}
			]
		};

		expect(getOverviewMessageText(message)).toBe('Let me grab the remaining benchmark details.');
	});

	it('falls back to display text after stripping serialized details', () => {
		const message = {
			content: `<details type="tool_calls" done="true"><summary>Tool Executed</summary>raw</details>
${JSON.stringify([{ voice: 'Spoken.' }, { display: 'Displayed.' }])}`
		};

		expect(getOverviewMessageText(message)).toBe('Displayed.');
	});
});
