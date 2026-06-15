import { describe, expect, it } from 'vitest';

import {
	getCopyableVoiceProtocolText,
	normalizeVoiceResponseChannel,
	planVoiceProtocolContent
} from './voiceProtocol';

describe('voiceProtocol', () => {
	it('normalizes invalid response channels', () => {
		expect(normalizeVoiceResponseChannel('invalid')).toBe('both');
	});

	it('passes plain text to both channels by default', () => {
		expect(planVoiceProtocolContent('hello')).toMatchObject({
			displayText: 'hello',
			voiceText: 'hello',
			hasStructuredContent: false
		});
	});

	it('splits structured display and voice content', () => {
		expect(planVoiceProtocolContent({ display: 'screen', voice: 'spoken' }, 'both')).toMatchObject({
			displayText: 'screen',
			voiceText: 'spoken',
			hasStructuredContent: true
		});
	});

	it('respects display-only routing', () => {
		expect(planVoiceProtocolContent({ display: 'screen', voice: 'spoken' }, 'display')).toMatchObject(
			{
				displayText: 'screen',
				voiceText: null
			}
		);
	});

	it('uses the rendered display text for copy', () => {
		expect(getCopyableVoiceProtocolText({ display: 'screen', voice: 'spoken' }, 'both')).toBe(
			'screen'
		);
	});
});
