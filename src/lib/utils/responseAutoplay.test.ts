import { describe, expect, it, vi } from 'vitest';

import {
	runResponseAutoplayAttempt,
	runResponseAutoplayEntryAttempt,
	type ResponseAutoplayState
} from './responseAutoplay';
import { getMessageContentParts } from './index';
import { planResponseOutputChannels } from './voiceProtocol';

describe('responseAutoplay', () => {
	it('dispatches each completed structured voice entry once in stream order', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);

		await runResponseAutoplayEntryAttempt(state, ['First voice.'], trigger);
		await runResponseAutoplayEntryAttempt(state, ['First voice.', 'First voice.'], trigger);
		await runResponseAutoplayEntryAttempt(
			state,
			['First voice.', 'First voice.', 'Third voice.'],
			trigger
		);

		expect(trigger.mock.calls).toEqual([['First voice.'], ['First voice.'], ['Third voice.']]);
		expect(state.autoplayVoiceStreamingDeliveredEntries).toEqual([
			'First voice.',
			'First voice.',
			'Third voice.'
		]);
	});

	it('queues newly completed structured entries while an earlier entry is synthesizing', async () => {
		const state: ResponseAutoplayState = {};
		let finishFirst: ((value: boolean) => void) | undefined;
		const trigger = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finishFirst = resolve;
					})
			)
			.mockResolvedValue(true);

		const firstAttempt = runResponseAutoplayEntryAttempt(state, ['First voice.'], trigger);
		await runResponseAutoplayEntryAttempt(state, ['First voice.', 'Second voice.'], trigger);
		finishFirst?.(true);
		await firstAttempt;

		expect(trigger.mock.calls).toEqual([['First voice.'], ['Second voice.']]);
		expect(state.autoplayVoiceStreamingDeliveredEntries).toEqual(['First voice.', 'Second voice.']);
	});

	it('removes formatting and symbols before structured voice reaches TTS', () => {
		const parts = getMessageContentParts(
			'## **Spoken heading** with [source](https://example.com) and `inline code` 🎉',
			'none'
		);
		const payload = parts.join(' ').trim();

		expect(payload).toBe('Spoken heading with source and inline code');
		expect(payload).not.toMatch(/[#*`\[\]()🎉]/u);
	});

	it('sanitizes only completed structured voice from a streaming Responses payload', () => {
		const output = [
			{
				type: 'message',
				id: 'msg_streaming_tts_payload',
				status: 'in_progress',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[{"type":"reasoning","text":"Never synthesize this."},{"type":"voice","text":"## **Spoken heading** with [source](https://example.com) and `inline code` 🎉"},{"type":"display","text":"Visible text still streaming'
					}
				]
			}
		];
		const plan = planResponseOutputChannels(output, 'both');
		const payload = getMessageContentParts(plan?.voiceText ?? '', 'none')
			.join(' ')
			.trim();

		expect(payload).toBe('Spoken heading with source and inline code');
		expect(payload).not.toContain('Never synthesize this');
		expect(payload).not.toContain('Visible text');
		expect(payload).not.toContain('output_text');
		expect(payload).not.toMatch(/[#*`\[\]()🎉]/u);
	});

	it('marks autoplay triggered only after synthesis succeeds', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);

		const result = await runResponseAutoplayAttempt(state, 'Speak this.', trigger);

		expect(result).toEqual({ attempted: true, triggered: true });
		expect(trigger).toHaveBeenCalledWith('Speak this.');
		expect(state).toMatchObject({
			autoplayVoiceStreamingPending: false,
			autoplayVoiceStreamingDeliveredText: 'Speak this.'
		});
	});

	it('leaves autoplay retryable when synthesis returns false', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

		expect(await runResponseAutoplayAttempt(state, 'Retry this.', trigger)).toEqual({
			attempted: true,
			triggered: false
		});
		expect(state.autoplayVoiceStreamingDeliveredText).toBeUndefined();
		expect(await runResponseAutoplayAttempt(state, 'Retry this.', trigger)).toEqual({
			attempted: true,
			triggered: true
		});
		expect(trigger).toHaveBeenCalledTimes(2);
	});

	it('prevents overlapping synthesis attempts while one is pending', async () => {
		const state: ResponseAutoplayState = {};
		let finishAttempt: ((value: boolean) => void) | undefined;
		const trigger = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finishAttempt = resolve;
					})
			)
			.mockResolvedValue(true);

		const firstAttempt = runResponseAutoplayAttempt(state, 'First voice.', trigger);
		expect(state.autoplayVoiceStreamingPending).toBe(true);
		expect(await runResponseAutoplayAttempt(state, 'First voice. Second voice.', trigger)).toEqual({
			attempted: false,
			triggered: false
		});

		finishAttempt?.(true);
		expect(await firstAttempt).toEqual({ attempted: true, triggered: true });
		expect(trigger).toHaveBeenNthCalledWith(1, 'First voice.');
		expect(trigger).toHaveBeenNthCalledWith(2, 'Second voice.');
		expect(state.autoplayVoiceStreamingDeliveredText).toBe('First voice. Second voice.');
	});

	it('synthesizes only newly appended voice text on later attempts', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);

		expect(await runResponseAutoplayAttempt(state, 'First voice.', trigger)).toEqual({
			attempted: true,
			triggered: true
		});
		expect(await runResponseAutoplayAttempt(state, 'First voice. Second voice.', trigger)).toEqual({
			attempted: true,
			triggered: true
		});
		expect(trigger).toHaveBeenNthCalledWith(1, 'First voice.');
		expect(trigger).toHaveBeenNthCalledWith(2, 'Second voice.');
	});

	it('speaks only new completed voice entries across cumulative Responses snapshots', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);
		const responseOutput = (text: string, status: 'in_progress' | 'completed' = 'in_progress') => [
			{
				type: 'message',
				id: 'msg_streaming_autoplay',
				status,
				role: 'assistant',
				content: [{ type: 'output_text', text }]
			}
		];

		const firstSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display still streaming'
			),
			'both'
		);
		expect(firstSnapshot?.voiceText).toBe('First voice.');
		await runResponseAutoplayAttempt(state, firstSnapshot?.voiceText ?? '', trigger);

		const secondSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display still streaming'
			),
			'both'
		);
		expect(secondSnapshot?.voiceText).toBe('First voice. Second voice.');
		await runResponseAutoplayAttempt(state, secondSnapshot?.voiceText ?? '', trigger);

		const finalSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display."}]',
				'completed'
			),
			'both'
		);
		expect(finalSnapshot?.voiceText).toBe('First voice. Second voice.');
		expect(
			await runResponseAutoplayAttempt(state, finalSnapshot?.voiceText ?? '', trigger)
		).toEqual({
			attempted: false,
			triggered: true
		});

		expect(trigger.mock.calls).toEqual([['First voice.'], ['Second voice.']]);
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('reasoning');
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('display');
	});

	it('speaks only the appended voice when Continue reuses cumulative message output', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);
		const priorOutput = [
			{
				type: 'message',
				id: 'msg_initial_response',
				status: 'completed',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[{"type":"voice","text":"Initial voice."},{"type":"display","text":"Initial display."}]'
					}
				]
			}
		];

		const initialPlan = planResponseOutputChannels(priorOutput, 'both');
		await runResponseAutoplayAttempt(state, initialPlan?.voiceText ?? '', trigger);

		const cumulativeContinuationOutput = [
			...priorOutput,
			{
				type: 'message',
				id: 'msg_continued_response',
				status: 'in_progress',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[{"type":"voice","text":"Continued voice."},{"type":"display","text":"Continued display."}]'
					}
				]
			}
		];
		const continuationPlan = planResponseOutputChannels(cumulativeContinuationOutput, 'both');

		expect(continuationPlan?.voiceText).toBe('Initial voice. Continued voice.');
		expect(continuationPlan?.displayText).toBe('Initial display.\nContinued display.');
		expect(continuationPlan?.displayText).not.toContain('output_text');
		expect(continuationPlan?.displayText?.match(/Initial display\./g)).toHaveLength(1);
		expect(
			await runResponseAutoplayAttempt(state, continuationPlan?.voiceText ?? '', trigger)
		).toEqual({ attempted: true, triggered: true });
		expect(trigger.mock.calls).toEqual([['Initial voice.'], ['Continued voice.']]);
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('display');
	});

	it('speaks only message voice added after a native tool-call cycle', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);
		const firstMessage = {
			type: 'message',
			id: 'msg_before_tool',
			status: 'completed',
			role: 'assistant',
			content: [
				{
					type: 'output_text',
					text: '[{"type":"voice","text":"Checking now."},{"type":"display","text":"Checking the source."}]'
				}
			]
		};

		const firstPlan = planResponseOutputChannels([firstMessage], 'both');
		await runResponseAutoplayAttempt(state, firstPlan?.voiceText ?? '', trigger);

		const outputAfterTool = [
			firstMessage,
			{
				type: 'function_call',
				id: 'fc_web_search',
				call_id: 'call_web_search',
				name: 'web_search',
				arguments: '{"query":"private tool payload"}',
				status: 'completed'
			},
			{
				type: 'function_call_output',
				id: 'fco_web_search',
				call_id: 'call_web_search',
				output: [{ type: 'output_text', text: 'private tool result' }],
				status: 'completed'
			},
			{
				type: 'message',
				id: 'msg_after_tool',
				status: 'in_progress',
				role: 'assistant',
				content: [
					{
						type: 'output_text',
						text: '[{"type":"voice","text":"I found it."},{"type":"display","text":"The source confirms the result."}]'
					}
				]
			}
		];
		const postToolPlan = planResponseOutputChannels(outputAfterTool, 'both');

		expect(postToolPlan?.voiceText).toBe('Checking now. I found it.');
		expect(postToolPlan?.displayText).toBe('Checking the source.\nThe source confirms the result.');
		expect(postToolPlan?.displayText).not.toContain('private tool');
		expect(postToolPlan?.displayText).not.toContain('function_call');
		expect(await runResponseAutoplayAttempt(state, postToolPlan?.voiceText ?? '', trigger)).toEqual(
			{
				attempted: true,
				triggered: true
			}
		);
		expect(trigger.mock.calls).toEqual([['Checking now.'], ['I found it.']]);
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('private tool');
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('display');
	});

	it('keeps parallel native tool calls silent before speaking the next message', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);
		const message = (id: string, voice: string, display: string) => ({
			type: 'message',
			id,
			status: 'completed',
			role: 'assistant',
			content: [
				{
					type: 'output_text',
					text: JSON.stringify([
						{ type: 'voice', text: voice },
						{ type: 'display', text: display }
					])
				}
			]
		});
		const firstMessage = message(
			'msg_before_parallel_tools',
			'Searching both sources.',
			'Searching.'
		);
		const firstPlan = planResponseOutputChannels([firstMessage], 'both');
		await runResponseAutoplayAttempt(state, firstPlan?.voiceText ?? '', trigger);

		const parallelToolOutput = [
			firstMessage,
			...['alpha', 'beta'].flatMap((name) => [
				{
					type: 'function_call',
					id: `fc_${name}`,
					call_id: `call_${name}`,
					name: `search_${name}`,
					arguments: JSON.stringify({ query: `private ${name} query` }),
					status: 'completed'
				},
				{
					type: 'function_call_output',
					id: `fco_${name}`,
					call_id: `call_${name}`,
					output: [{ type: 'output_text', text: `private ${name} result` }],
					status: 'completed'
				}
			]),
			message('msg_after_parallel_tools', 'Both searches finished.', 'Combined results are ready.')
		];
		const finalPlan = planResponseOutputChannels(parallelToolOutput, 'both');

		expect(finalPlan?.voiceText).toBe('Searching both sources. Both searches finished.');
		expect(finalPlan?.displayText).toBe('Searching.\nCombined results are ready.');
		expect(finalPlan?.displayText).not.toContain('private');
		expect(finalPlan?.displayText).not.toContain('function_call');
		expect(await runResponseAutoplayAttempt(state, finalPlan?.voiceText ?? '', trigger)).toEqual({
			attempted: true,
			triggered: true
		});
		expect(trigger.mock.calls).toEqual([['Searching both sources.'], ['Both searches finished.']]);
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('private');
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('Combined results');
	});

	it('queues a later parsed voice entry while first-entry synthesis is pending', async () => {
		const state: ResponseAutoplayState = {};
		let finishFirstSynthesis: ((value: boolean) => void) | undefined;
		const trigger = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finishFirstSynthesis = resolve;
					})
			)
			.mockResolvedValue(true);
		const responseOutput = (text: string) => [
			{
				type: 'message',
				id: 'msg_overlapping_stream_autoplay',
				status: 'in_progress',
				role: 'assistant',
				content: [{ type: 'output_text', text }]
			}
		];

		const firstSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display still streaming'
			),
			'both'
		);
		const firstAttempt = runResponseAutoplayAttempt(state, firstSnapshot?.voiceText ?? '', trigger);
		expect(state.autoplayVoiceStreamingPending).toBe(true);

		const secondSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display still streaming'
			),
			'both'
		);
		expect(secondSnapshot?.voiceText).toBe('First voice. Second voice.');
		expect(
			await runResponseAutoplayAttempt(state, secondSnapshot?.voiceText ?? '', trigger)
		).toEqual({
			attempted: false,
			triggered: false
		});
		expect(state.autoplayVoiceStreamingQueuedText).toBe('First voice. Second voice.');

		finishFirstSynthesis?.(true);
		expect(await firstAttempt).toEqual({ attempted: true, triggered: true });
		expect(trigger.mock.calls).toEqual([['First voice.'], ['Second voice.']]);
		expect(state.autoplayVoiceStreamingDeliveredText).toBe('First voice. Second voice.');
		expect(state.autoplayVoiceStreamingPending).toBe(false);
	});

	it('retains the latest cumulative voice across several snapshots while synthesis is pending', async () => {
		const state: ResponseAutoplayState = {};
		let finishFirstSynthesis: ((value: boolean) => void) | undefined;
		const trigger = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finishFirstSynthesis = resolve;
					})
			)
			.mockResolvedValue(true);
		const responseOutput = (text: string) => [
			{
				type: 'message',
				id: 'msg_rapid_stream_autoplay',
				status: 'in_progress',
				role: 'assistant',
				content: [{ type: 'output_text', text }]
			}
		];
		const voiceText = (text: string) =>
			planResponseOutputChannels(responseOutput(text), 'both')?.voiceText ?? '';

		const firstVoice = voiceText(
			'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display still streaming'
		);
		const firstAttempt = runResponseAutoplayAttempt(state, firstVoice, trigger);

		const secondVoice = voiceText(
			'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display still streaming'
		);
		expect(await runResponseAutoplayAttempt(state, secondVoice, trigger)).toEqual({
			attempted: false,
			triggered: false
		});

		const thirdVoice = voiceText(
			'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display."}][{"type":"voice","text":"Third voice."},{"type":"display","text":"Third display still streaming'
		);
		expect(thirdVoice).toBe('First voice. Second voice. Third voice.');
		expect(await runResponseAutoplayAttempt(state, thirdVoice, trigger)).toEqual({
			attempted: false,
			triggered: false
		});
		expect(state.autoplayVoiceStreamingQueuedText).toBe(thirdVoice);

		finishFirstSynthesis?.(true);
		expect(await firstAttempt).toEqual({ attempted: true, triggered: true });
		expect(trigger.mock.calls).toEqual([['First voice.'], ['Second voice. Third voice.']]);
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('reasoning');
		expect(trigger.mock.calls.flat().join(' ')).not.toContain('display');
		expect(state.autoplayVoiceStreamingDeliveredText).toBe(thirdVoice);
		expect(state.autoplayVoiceStreamingQueuedText).toBeUndefined();
		expect(state.autoplayVoiceStreamingPending).toBe(false);
	});

	it('retries queued cumulative voice after pending first-entry synthesis fails', async () => {
		const state: ResponseAutoplayState = {};
		let finishFirstSynthesis: ((value: boolean) => void) | undefined;
		const trigger = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finishFirstSynthesis = resolve;
					})
			)
			.mockResolvedValueOnce(true);
		const responseOutput = (text: string) => [
			{
				type: 'message',
				id: 'msg_failed_stream_autoplay',
				status: 'in_progress',
				role: 'assistant',
				content: [{ type: 'output_text', text }]
			}
		];

		const firstSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display still streaming'
			),
			'both'
		);
		const firstAttempt = runResponseAutoplayAttempt(state, firstSnapshot?.voiceText ?? '', trigger);

		const secondSnapshot = planResponseOutputChannels(
			responseOutput(
				'[{"type":"reasoning","text":"Never speak this."},{"type":"voice","text":"First voice."},{"type":"display","text":"First display."}][{"type":"voice","text":"Second voice."},{"type":"display","text":"Second display still streaming'
			),
			'both'
		);
		expect(
			await runResponseAutoplayAttempt(state, secondSnapshot?.voiceText ?? '', trigger)
		).toEqual({
			attempted: false,
			triggered: false
		});

		finishFirstSynthesis?.(false);
		expect(await firstAttempt).toEqual({ attempted: true, triggered: false });
		expect(state.autoplayVoiceStreamingPending).toBe(false);
		expect(state.autoplayVoiceStreamingDeliveredText).toBeUndefined();
		expect(state.autoplayVoiceStreamingQueuedText).toBe('First voice. Second voice.');

		expect(
			await runResponseAutoplayAttempt(state, secondSnapshot?.voiceText ?? '', trigger)
		).toEqual({
			attempted: true,
			triggered: true
		});
		expect(trigger.mock.calls).toEqual([['First voice.'], ['First voice. Second voice.']]);
		expect(state.autoplayVoiceStreamingDeliveredText).toBe('First voice. Second voice.');
		expect(state.autoplayVoiceStreamingQueuedText).toBeUndefined();
	});

	it('does not synthesize an unchanged cumulative voice transcript twice', async () => {
		const state: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);

		await runResponseAutoplayAttempt(state, 'One voice entry.', trigger);
		expect(await runResponseAutoplayAttempt(state, 'One voice entry.', trigger)).toEqual({
			attempted: false,
			triggered: true
		});
		expect(trigger).toHaveBeenCalledTimes(1);
	});

	it('does not carry delivered voice into a regenerated assistant response', async () => {
		const originalResponse: ResponseAutoplayState = {};
		const regeneratedResponse: ResponseAutoplayState = {};
		const trigger = vi.fn(async () => true);

		expect(
			await runResponseAutoplayAttempt(originalResponse, 'Shared response text.', trigger)
		).toEqual({
			attempted: true,
			triggered: true
		});
		expect(
			await runResponseAutoplayAttempt(regeneratedResponse, 'Shared response text.', trigger)
		).toEqual({
			attempted: true,
			triggered: true
		});

		expect(trigger.mock.calls).toEqual([['Shared response text.'], ['Shared response text.']]);
		expect(originalResponse.autoplayVoiceStreamingDeliveredText).toBe('Shared response text.');
		expect(regeneratedResponse.autoplayVoiceStreamingDeliveredText).toBe('Shared response text.');
		expect(originalResponse).not.toBe(regeneratedResponse);
	});

	it('clears the pending lock when synthesis throws', async () => {
		const state: ResponseAutoplayState = {};

		await expect(
			runResponseAutoplayAttempt(state, 'Throwing voice.', async () => {
				throw new Error('synthesis failed');
			})
		).rejects.toThrow('synthesis failed');
		expect(state.autoplayVoiceStreamingPending).toBe(false);
		expect(state.autoplayVoiceStreamingDeliveredText).toBeUndefined();
	});
});
