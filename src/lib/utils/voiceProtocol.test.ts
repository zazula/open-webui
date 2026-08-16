import { describe, expect, it } from 'vitest';

import {
	extractResponseMessageText,
	getCopyableVoiceProtocolText,
	getDisplayableVoiceProtocolText,
	getSpeakableVoiceProtocolText,
	normalizeVoiceResponseChannel,
	planResponseOutputChannels,
	planVoiceProtocolContent,
	resolveVoiceProtocolDisplayText
} from './voiceProtocol';

describe('voiceProtocol', () => {
	it('normalizes invalid response channels', () => {
		expect(normalizeVoiceResponseChannel('invalid')).toBe('both');
	});

	it('keeps plain text on display and silent on voice by default', () => {
		expect(planVoiceProtocolContent('hello')).toMatchObject({
			displayText: 'hello',
			voiceText: '',
			hasStructuredContent: false
		});
	});

	it('extracts strict speak blocks from rendered blockquotes', () => {
		expect(
			planVoiceProtocolContent('Preface\n> 🔊 First line\n> second line\nAfterword', 'both')
		).toMatchObject({
			displayText: 'Preface\n> 🔊 First line\n> second line\nAfterword',
			voiceText: 'First line second line',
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
		expect(
			planVoiceProtocolContent({ display: 'screen', voice: 'spoken' }, 'display')
		).toMatchObject({
			displayText: 'screen',
			voiceText: null
		});
	});

	it('uses the rendered display text for copy', () => {
		expect(getCopyableVoiceProtocolText({ display: 'screen', voice: 'spoken' }, 'both')).toBe(
			'screen'
		);
	});

	it('extracts voice text from raw json arrays for copy', () => {
		expect(
			getCopyableVoiceProtocolText('[{"type":"voice","text":"Hello from the array"}]', 'both')
		).toBe('Hello from the array');
	});

	it('extracts voice text from raw json objects for copy', () => {
		expect(
			getCopyableVoiceProtocolText('{"type":"voice","text":"Hello from the object"}', 'both')
		).toBe('Hello from the object');
	});

	it('splits ordered structured parts into display, voice, and preview text', () => {
		const plan = planVoiceProtocolContent(
			[
				{ type: 'voice', text: 'Starting now.' },
				{ type: 'display', text: 'Visible progress' },
				{ type: 'preview', format: 'svg', text: '<svg></svg>' },
				{ type: 'details', title: 'Drill-down', text: 'Hidden details' },
				{ type: 'voice', text: 'Halfway there.' }
			],
			'both'
		);

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.rawVoiceText).toBe('Starting now. Halfway there.');
		expect(plan.rawPreviewText).toContain('```svg');
		expect(plan.rawPreviewText).toContain('<svg></svg>');
		expect(plan.rawDisplayText).toContain('Visible progress');
		expect(plan.rawDisplayText).toContain('<details>');
		expect(plan.rawDisplayText).toContain('<summary>Drill-down</summary>');
		expect(plan.displayText).toContain('Visible progress');
		expect(plan.displayText).toContain('<details>');
		expect(plan.displayText).toContain('<summary>Drill-down</summary>');
		expect(plan.voiceText).toBe('Starting now. Halfway there.');
	});

	it('extracts completed streaming voice parts before the full json response finishes', () => {
		const plan = planVoiceProtocolContent(
			'[\n{"type":"voice","text":"Let me pull up the latest versions."},\n{"type":"details","title":"Checking","open":false,"details":"Working"},\n{"type":"display","text":"Based on my search',
			'both'
		);

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Let me pull up the latest versions.');
		expect(plan.displayText).toContain('<summary>Checking</summary>');
		expect(plan.displayText).toContain('Working');
	});

	it('extracts completed streaming display parts before the full json response finishes', () => {
		const plan = planVoiceProtocolContent(
			'[\n{"type":"voice","text":"Let me pull up the latest versions."},\n{"type":"display","text":"Based on my search results, here\\u2019s the latest:"},\n{"type":"details","title":"Checking","open":false,"details":"Working',
			'both'
		);

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Let me pull up the latest versions.');
		expect(plan.displayText).toBe('Based on my search results, here’s the latest:');
		expect(plan.displayText).not.toContain('"type":"voice"');
	});

	it('buffers structured transport instead of displaying raw incomplete entries', () => {
		const pendingToolCalls =
			'[\n{"type":"voice","text":"Checking."},\n{"type":"tool_calls","calls":[{"name":"web_search","arguments":{"query":"memory loss"},"status":"completed"}]},\n{"type":"display","text":"Found evidence';

		expect(getDisplayableVoiceProtocolText(pendingToolCalls, 'both')).toBe('');
		expect(getDisplayableVoiceProtocolText(pendingToolCalls, 'both')).not.toContain('tool_calls');
		expect(getDisplayableVoiceProtocolText(pendingToolCalls, 'both')).not.toContain(
			'Found evidence'
		);
	});

	it('buffers raw structured transport when the first entry is incomplete', () => {
		const incompleteFirstEntry = '[\n{"type":"display","text":"This is still streaming';

		expect(getDisplayableVoiceProtocolText(incompleteFirstEntry, 'both')).toBe('');
		expect(planVoiceProtocolContent(incompleteFirstEntry, 'both')).toMatchObject({
			hasStructuredContent: true,
			displayText: null,
			voiceText: null
		});
	});

	it('buffers completed voice as display fallback while a later display entry is incomplete', () => {
		const partialStructuredResponse =
			'[\n{"type":"reasoning","text":"Do not show this."},\n{"type":"voice","text":"Speak this now."},\n{"type":"display","text":"Visible markdown still streaming';

		const plan = planVoiceProtocolContent(partialStructuredResponse, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Speak this now.');
		expect(getSpeakableVoiceProtocolText(partialStructuredResponse, 'both')).toBe(
			'Speak this now.'
		);
		expect(getDisplayableVoiceProtocolText(partialStructuredResponse, 'both')).toBe('');
		expect(getDisplayableVoiceProtocolText(partialStructuredResponse, 'both')).not.toContain(
			'reasoning'
		);
	});

	it('routes completed voice from an incomplete fenced json stream without exposing transport', () => {
		const partialFencedResponse =
			'```json\n[\n{"type":"reasoning","text":"Do not show this."},\n{"type":"voice","text":"Speak fenced voice now."},\n{"type":"display","text":"Fenced display still streaming';

		const plan = planVoiceProtocolContent(partialFencedResponse, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Speak fenced voice now.');
		expect(getSpeakableVoiceProtocolText(partialFencedResponse, 'both')).toBe(
			'Speak fenced voice now.'
		);
		expect(getDisplayableVoiceProtocolText(partialFencedResponse, 'both')).toBe('');
		expect(getDisplayableVoiceProtocolText(partialFencedResponse, 'both')).not.toContain('```json');
		expect(getDisplayableVoiceProtocolText(partialFencedResponse, 'both')).not.toContain(
			'reasoning'
		);
	});

	it('buffers structured entries that are not displayable text', () => {
		const toolCallOnly =
			'{"type":"tool_calls","calls":[{"name":"web_search","arguments":{"query":"memory loss"},"status":"pending"}]}';

		expect(getDisplayableVoiceProtocolText(toolCallOnly, 'both')).toBe('');
		expect(planVoiceProtocolContent(toolCallOnly, 'both')).toMatchObject({
			hasStructuredContent: true,
			displayText: null,
			voiceText: null
		});
	});

	it('streams only completed display entries from structured transport', () => {
		const partialAfterCompletedDisplay =
			'[\n{"type":"display","text":"First complete entry."},\n{"type":"display","text":"Second incomplete';

		expect(getDisplayableVoiceProtocolText(partialAfterCompletedDisplay, 'both')).toBe(
			'First complete entry.'
		);
	});

	it('detects partial structured arrays after native reasoning details in regular chat', () => {
		const content =
			'<details type="reasoning" done="true"><summary>Thought</summary>hidden</details>\n[\n{"type":"reasoning","text":"Do not show this."},\n{"type":"voice","text":"Say this."},\n{"type":"display","text":"Display complete."},\n{"type":"tool_calls","calls":[{"name":"query_listings"';

		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Say this.');
		expect(plan.displayText).toBe('Display complete.');
		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('Display complete.');
		expect(getDisplayableVoiceProtocolText(content, 'both')).not.toContain('"type"');
		expect(getDisplayableVoiceProtocolText(content, 'both')).not.toContain('Do not show this');
	});

	it('buffers raw arrays after native reasoning details when the first structured entry is incomplete', () => {
		const content =
			'<details type="reasoning" done="true"><summary>Thought</summary>hidden</details>\n[\n{"type":"reasoning","text":"Still streaming';

		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.displayText).toBe(null);
		expect(plan.voiceText).toBe(null);
		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('');
	});

	it('never exposes a completed reasoning entry while its enclosing array is still streaming', () => {
		const content = '[\n{"type":"reasoning","text":"Never render this reasoning."},\n';
		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan).toMatchObject({
			hasStructuredContent: true,
			displayText: null,
			voiceText: null
		});
		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('');
		expect(getSpeakableVoiceProtocolText(content, 'both')).toBe('');
	});

	it('never routes a standalone reasoning record to display or speech', () => {
		const content = '{"type":"reasoning","text":"Never render this reasoning."}';
		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan).toMatchObject({
			hasStructuredContent: true,
			displayText: null,
			voiceText: null
		});
		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('');
		expect(getSpeakableVoiceProtocolText(content, 'both')).toBe('');
	});

	it('supports details parts that use the details field instead of text', () => {
		const plan = planVoiceProtocolContent(
			[
				{ type: 'display', text: 'Top line' },
				{ type: 'details', title: 'Checking', details: 'Working through it' }
			],
			'both'
		);

		expect(plan.displayText).toContain('Top line');
		expect(plan.displayText).toContain('<summary>Checking</summary>');
		expect(plan.displayText).toContain('Working through it');
	});

	it('extracts only voice text from concatenated structured response arrays', () => {
		const content = `[
  {
    "type": "reasoning",
    "text": "The user is explaining the architecture: OpenWebUI -> chat completions proxy."
  },
  {
    "type": "voice",
    "text": "Got it — the proxy is stripping OpenWebUI's injected system prompt and tools before they reach me. Let me find the right repo and file the issue."
  },
  {
    "type": "display",
    "text": "## Issue to file: OpenWebUI prompt + tools stripped at proxy"
  }
][
  {
    "type": "reasoning",
    "text": "The proxy is clearly zazula/front-door."
  },
  {
    "type": "voice",
    "text": "Found it — the proxy is zazula/front-door. Filing the issue now."
  },
  {
    "type": "display",
    "text": "## Repo identified: zazula/front-door"
  }
][
  {
    "type": "reasoning",
    "text": "The dry run looks good."
  },
  {
    "type": "voice",
    "text": "Dry run looks good. Want me to submit it for real?"
  },
  {
    "type": "display",
    "text": "## Issue ready — zazula/front-door"
  }
]`;

		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe(
			"Got it — the proxy is stripping OpenWebUI's injected system prompt and tools before they reach me. Let me find the right repo and file the issue. Found it — the proxy is zazula/front-door. Filing the issue now. Dry run looks good. Want me to submit it for real?"
		);
		expect(plan.displayText).toContain('## Issue to file');
		expect(plan.displayText).toContain('## Repo identified');
		expect(plan.displayText).toContain('## Issue ready');
		expect(getSpeakableVoiceProtocolText(content, 'both')).toBe(plan.voiceText);
		expect(getSpeakableVoiceProtocolText(content, 'both')).not.toContain('The user is explaining');
		expect(getSpeakableVoiceProtocolText(content, 'both')).not.toContain('## Issue');
	});

	it('unwraps Responses message output_text before routing structured parts', () => {
		const output = [
			{
				type: 'message',
				id: 'msg_test',
				status: 'completed',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: JSON.stringify([
							{ type: 'reasoning', text: 'Do not show or speak this.' },
							{ type: 'voice', text: 'Speak this now.' },
							{ type: 'display', text: '## Visible result' }
						])
					}
				]
			}
		];
		const content = JSON.stringify(output);

		const plan = planVoiceProtocolContent(content, 'both');

		expect(extractResponseMessageText(output)).toContain('Speak this now.');
		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Speak this now.');
		expect(plan.displayText).toBe('## Visible result');
		expect(plan.displayText).not.toContain('reasoning');
		expect(plan.displayText).not.toContain('output_text');
	});

	it('exposes completed voice from a streaming Responses output before display completes', () => {
		const output = [
			{
				type: 'message',
				id: 'msg_streaming',
				status: 'in_progress',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[\n{"type":"reasoning","text":"Do not show or speak this."},\n{"type":"voice","text":"Speak this before completion."},\n{"type":"display","text":"Visible result still streaming'
					}
				]
			}
		];

		const plan = planResponseOutputChannels(output, 'both');

		expect(plan).not.toBeNull();
		expect(plan?.hasStructuredContent).toBe(true);
		expect(plan?.voiceText).toBe('Speak this before completion.');
		expect(plan?.voiceEntries).toEqual(['Speak this before completion.']);
		expect(plan?.displayText).toBeNull();
		expect(plan?.voiceText).not.toContain('reasoning');
	});

	it('routes concatenated arrays inside a streaming Responses output without exposing transport json', () => {
		const output = [
			{
				type: 'message',
				id: 'msg_streaming_concatenated',
				status: 'in_progress',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[\n{"type":"reasoning","text":"Never render or speak this."},\n{"type":"voice","text":"First voice is ready."},\n{"type":"display","text":"## First visible status"}\n][\n{"type":"voice","text":"Second voice is ready."},\n{"type":"display","text":"Second display still streaming'
					}
				]
			}
		];

		const plan = planResponseOutputChannels(output, 'both');

		expect(plan).not.toBeNull();
		expect(plan?.hasStructuredContent).toBe(true);
		expect(plan?.voiceText).toBe('First voice is ready. Second voice is ready.');
		expect(plan?.displayText).toBe('## First visible status');
		expect(plan?.displayText).not.toContain('reasoning');
		expect(plan?.displayText).not.toContain('output_text');
		expect(plan?.displayText).not.toContain('Second display still streaming');
	});

	it('routes every completed concatenated array from a Responses output without exposing transport json', () => {
		const output = [
			{
				type: 'message',
				id: 'msg_completed_concatenated',
				status: 'completed',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text:
							'[{"type":"reasoning","text":"Never render or speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}]' +
							'[{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display."},{"type":"tool_calls","calls":[{"name":"web_search","status":"completed"}]}]' +
							'[{"type":"voice","text":"Third voice."},{"type":"display","text":"Third display."}]'
					}
				]
			}
		];

		const plan = planResponseOutputChannels(output, 'both');

		expect(plan?.hasStructuredContent).toBe(true);
		expect(plan?.voiceText).toBe('First voice. Second voice. Third voice.');
		expect(plan?.displayText).toBe('First display.\nSecond display.\nThird display.');
		expect(plan?.displayText).not.toContain('reasoning');
		expect(plan?.displayText).not.toContain('tool_calls');
		expect(plan?.displayText).not.toContain('output_text');
	});

	it('keeps completed display parts visible while the next concatenated array is incomplete', () => {
		const content =
			'[\n{"type":"voice","text":"First voice."},\n{"type":"display","text":"## First status"}\n][\n{"type":"display","text":"Second status still streaming';

		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('First voice.');
		expect(plan.displayText).toBe('## First status');
		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('## First status');
	});

	it('adds completed entries from a later partial concatenated array', () => {
		const content =
			'[\n{"type":"display","text":"First array display."}\n][\n{"type":"voice","text":"Second voice."},\n{"type":"display","text":"Second array display."},\n{"type":"display","text":"Third display still streaming';

		const plan = planVoiceProtocolContent(content, 'both');

		expect(plan.hasStructuredContent).toBe(true);
		expect(plan.voiceText).toBe('Second voice.');
		expect(plan.displayText).toBe('First array display.\nSecond array display.');
	});

	it('does not fall back to display text for speech when structured content has no voice part', () => {
		const content = '[{"type":"display","text":"Visible only."}]';

		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('Visible only.');
		expect(getSpeakableVoiceProtocolText(content, 'both')).toBe('');
	});

	it('uses voice as a visible fallback when structured content has no display part', () => {
		const content =
			'[{"type":"reasoning","text":"Do not show this."},{"type":"voice","text":"Visible fallback."}]';

		expect(getDisplayableVoiceProtocolText(content, 'both')).toBe('Visible fallback.');
		expect(getDisplayableVoiceProtocolText(content, 'both')).not.toContain('Do not show this');
		expect(getSpeakableVoiceProtocolText(content, 'both')).toBe('Visible fallback.');
	});

	it('renders only completed display text through the streaming UI resolver', () => {
		const rawStructuredOutput =
			'[{"type":"reasoning","text":"Never render this."},{"type":"voice","text":"Speak this now."},{"type":"display","text":"## Visible status"},{"type":"display","text":"Still streaming';
		const channelPlan = planVoiceProtocolContent(rawStructuredOutput, 'both');

		const resolved = resolveVoiceProtocolDisplayText({
			serializedOutputContent: rawStructuredOutput,
			rawMessageContent: rawStructuredOutput,
			bufferedDisplayText: channelPlan.displayText ?? '',
			channelPlan,
			done: false
		});

		expect(resolved).toMatchObject({
			displayText: '## Visible status',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
		expect(resolved.displayText).not.toContain('reasoning');
		expect(resolved.displayText).not.toContain('Speak this now');
		expect(resolved.displayText).not.toContain('Still streaming');
		expect(resolved.displayText).not.toContain('"type"');
	});

	it('advances regular-chat display from Responses snapshots without rendering wrapper json', () => {
		const responseOutput = (text: string, status: 'in_progress' | 'completed') => [
			{
				type: 'message',
				id: 'msg_regular_chat_stream',
				status,
				role: 'assistant',
				content: [{ type: 'output_text', text }]
			}
		];
		const resolveSnapshot = (output: ReturnType<typeof responseOutput>, done: boolean) => {
			const channelPlan = planResponseOutputChannels(output, 'display');
			expect(channelPlan).not.toBeNull();

			return resolveVoiceProtocolDisplayText({
				serializedOutputContent: JSON.stringify(output),
				rawMessageContent: JSON.stringify(output),
				bufferedDisplayText: channelPlan?.displayText ?? '',
				channelPlan: channelPlan!,
				done
			});
		};

		const streaming = resolveSnapshot(
			responseOutput(
				'[{"type":"reasoning","text":"Never render this."},{"type":"voice","text":"Never render voice in regular chat."},{"type":"display","text":"First visible update."}]' +
					'[{"type":"display","text":"Second update still streaming',
				'in_progress'
			),
			false
		);
		expect(streaming).toMatchObject({
			displayText: 'First visible update.',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});

		const completed = resolveSnapshot(
			responseOutput(
				'[{"type":"reasoning","text":"Never render this."},{"type":"voice","text":"Never render voice in regular chat."},{"type":"display","text":"First visible update."}]' +
					'[{"type":"display","text":"Second visible update."}]',
				'completed'
			),
			true
		);
		expect(completed).toMatchObject({
			displayText: 'First visible update.\nSecond visible update.',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
		expect(`${streaming.displayText}\n${completed.displayText}`).not.toMatch(
			/reasoning|output_text|Never render|"type"/
		);
	});

	it('keeps completed reasoning and tool-call-only transport hidden in regular chat', () => {
		const rawStructuredOutput =
			'[{"type":"reasoning","text":"Never render this."},{"type":"tool_calls","calls":[{"name":"web_search","status":"completed"}]}]';
		const channelPlan = planVoiceProtocolContent(rawStructuredOutput, 'display');

		expect(
			resolveVoiceProtocolDisplayText({
				serializedOutputContent: '',
				rawMessageContent: rawStructuredOutput,
				bufferedDisplayText: channelPlan.displayText ?? '',
				channelPlan,
				done: true
			})
		).toMatchObject({
			displayText: '',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
	});

	it('keeps a completed Responses wrapper with only reasoning and tool calls hidden', () => {
		const wrappedOutput = JSON.stringify([
			{
				type: 'message',
				id: 'msg_hidden_transport',
				status: 'completed',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: JSON.stringify([
							{ type: 'reasoning', text: 'Never render wrapped reasoning.' },
							{
								type: 'tool_calls',
								calls: [{ name: 'web_search', status: 'completed' }]
							}
						])
					}
				]
			}
		]);
		const channelPlan = planVoiceProtocolContent(wrappedOutput, 'display');

		const resolved = resolveVoiceProtocolDisplayText({
			serializedOutputContent: '',
			rawMessageContent: wrappedOutput,
			bufferedDisplayText: channelPlan.displayText ?? '',
			channelPlan,
			done: true
		});

		expect(resolved).toMatchObject({
			displayText: '',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
		expect(resolved.displayText).not.toMatch(/output_text|reasoning|tool_calls|web_search/);
	});

	it('shows completed voice-only structured content as readable text without exposing json', () => {
		const rawStructuredOutput =
			'[{"type":"reasoning","text":"Never render this."},{"type":"voice","text":"Readable spoken result."}]';
		const channelPlan = planVoiceProtocolContent(rawStructuredOutput, 'both');

		const resolved = resolveVoiceProtocolDisplayText({
			serializedOutputContent: '',
			rawMessageContent: rawStructuredOutput,
			bufferedDisplayText: channelPlan.displayText ?? '',
			channelPlan,
			done: true
		});

		expect(resolved).toMatchObject({
			displayText: 'Readable spoken result.',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
		expect(resolved.displayText).not.toMatch(/reasoning|voice|"type"|Never render/);
	});

	it('shows voice-only content from a completed Responses wrapper without exposing json', () => {
		const wrappedOutput = JSON.stringify([
			{
				type: 'message',
				id: 'msg_wrapped_voice_only',
				status: 'completed',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: JSON.stringify([
							{ type: 'reasoning', text: 'Never render wrapped reasoning.' },
							{ type: 'voice', text: 'Readable wrapped voice.' }
						])
					}
				]
			}
		]);
		const channelPlan = planVoiceProtocolContent(wrappedOutput, 'both');

		const resolved = resolveVoiceProtocolDisplayText({
			serializedOutputContent: '',
			rawMessageContent: wrappedOutput,
			bufferedDisplayText: channelPlan.displayText ?? '',
			channelPlan,
			done: true
		});

		expect(resolved).toMatchObject({
			displayText: 'Readable wrapped voice.',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
		expect(resolved.displayText).not.toMatch(/output_text|reasoning|"voice"|"type"|Never render/);
	});

	it('keeps malformed raw structured output buffered while streaming', () => {
		const rawStructuredOutput =
			'[{"type":"voice","text":"Visible fallback"}{"type":"display","text":"Missing comma"}]';

		expect(
			resolveVoiceProtocolDisplayText({
				serializedOutputContent: rawStructuredOutput,
				rawMessageContent: rawStructuredOutput,
				bufferedDisplayText: '',
				channelPlan: {
					requestedChannel: 'both',
					hasStructuredContent: true,
					rawDisplayText: null,
					rawVoiceText: null,
					rawPreviewText: null,
					rawDetailsText: null,
					displayText: null,
					voiceText: null
				},
				done: false
			})
		).toMatchObject({
			displayText: '',
			shouldUseStructuredStreamDisplay: true,
			usedCompletedFallback: false
		});
	});

	it('falls back to raw structured output after completion when parsing failed', () => {
		const rawStructuredOutput =
			'[{"type":"voice","text":"Visible fallback"}{"type":"display","text":"Missing comma"}]';

		expect(
			resolveVoiceProtocolDisplayText({
				serializedOutputContent: rawStructuredOutput,
				rawMessageContent: rawStructuredOutput,
				bufferedDisplayText: '',
				channelPlan: {
					requestedChannel: 'both',
					hasStructuredContent: true,
					rawDisplayText: null,
					rawVoiceText: null,
					rawPreviewText: null,
					rawDetailsText: null,
					displayText: null,
					voiceText: null
				},
				done: true
			})
		).toMatchObject({
			displayText: rawStructuredOutput,
			shouldUseStructuredStreamDisplay: false,
			usedCompletedFallback: true
		});
	});

	it('recognizes a completed partial reasoning record as structured transport', () => {
		const partialReasoning =
			'[\n{"type":"reasoning","text":"Fixture reasoning must never render."},';

		expect(planVoiceProtocolContent(partialReasoning, 'both')).toMatchObject({
			hasStructuredContent: true,
			displayText: null,
			voiceText: null
		});
	});

	it('falls back to malformed inner output_text after a completed Responses wrapper', () => {
		const malformedInnerOutput =
			'[{"type":"voice","text":"Visible fallback"}{"type":"display","text":"Missing comma"}]';
		const wrappedOutput = JSON.stringify([
			{
				type: 'message',
				id: 'msg_malformed_wrapped',
				status: 'completed',
				role: 'assistant',
				content: [{ type: 'output_text', text: malformedInnerOutput }]
			}
		]);
		const channelPlan = planVoiceProtocolContent(wrappedOutput, 'both');

		expect(
			resolveVoiceProtocolDisplayText({
				serializedOutputContent: wrappedOutput,
				rawMessageContent: wrappedOutput,
				bufferedDisplayText: channelPlan.displayText ?? '',
				channelPlan,
				done: true
			})
		).toMatchObject({
			displayText: malformedInnerOutput,
			shouldUseStructuredStreamDisplay: false,
			usedCompletedFallback: true
		});
	});
});
