<script context="module" lang="ts">
	let sharedAssistantOutputGuardActive = false;
	let sharedSuppressSpeechUntilMs = 0;
</script>

<script lang="ts">
	import { config, isApp, models, settings, showCallOverlay, TTSWorker } from '$lib/stores';
	import { onMount, tick, getContext, onDestroy, createEventDispatcher } from 'svelte';

	const dispatch = createEventDispatcher();

	import { blobToFile, removeAllDetails } from '$lib/utils';
	import {
		describeMediaError,
		getAudioSupportSnapshot,
		reportAudioDebug,
		summarizeAudioBlob,
		summarizeAudioResponse
	} from '$lib/utils/audio';
	import { generateEmoji } from '$lib/apis';
	import { synthesizeOpenAISpeech, transcribeAudio } from '$lib/apis/audio';

	import { toast } from 'svelte-sonner';

	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import VideoInputMenu from './CallOverlay/VideoInputMenu.svelte';
	import MicSolid from '$lib/components/icons/MicSolid.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';

	const i18n = getContext('i18n');

	const isVoiceTraceEnabled = () =>
		typeof localStorage !== 'undefined' && localStorage.getItem('OPEN_WEBUI_VOICE_TRACE') === '1';

	const logVoiceTrace = (event: string, payload: unknown) => {
		if (!isVoiceTraceEnabled()) {
			return;
		}

		const entry = {
			at: Date.now(),
			event,
			payload
		};

		if (typeof window !== 'undefined') {
			const traceWindow = window as typeof window & {
				__OPEN_WEBUI_VOICE_TRACE_EVENTS?: (typeof entry)[];
			};
			traceWindow.__OPEN_WEBUI_VOICE_TRACE_EVENTS =
				traceWindow.__OPEN_WEBUI_VOICE_TRACE_EVENTS ?? [];
			traceWindow.__OPEN_WEBUI_VOICE_TRACE_EVENTS.push(entry);
			window.dispatchEvent(new CustomEvent('open-webui:voice-trace', { detail: entry }));
		}
	};

	export let eventTarget: EventTarget;
	export let submitPrompt: Function;
	export let stopResponse: Function;
	export let files;
	export let chatId;
	export let modelId;
	export let compact = false;

	let wakeLock = null;

	let model = null;

	let loading = false;
	let confirmed = false;
	let interrupted = false;
	let assistantSpeaking = false;

	let emoji = null;
	let camera = false;
	let cameraStream = null;

	let chatStreaming = false;
	let rmsLevel = 0;
	let hasStartedSpeaking = false;
	let transcription = '';
	let mediaRecorder;
	let audioStream = null;
	let audioChunks = [];
	let speechRecognition;
	let supportsBrowserStt = false;
	let useWebStt = false;
	let speechEndResolver = null;

	let micManualMuted = false;
	let micAutoMuted = false;

	const isAssistantOutputSuppressed = () =>
		assistantOutputGuardActive ||
		sharedAssistantOutputGuardActive ||
		performance.now() < suppressSpeechUntilMs ||
		performance.now() < sharedSuppressSpeechUntilMs;
	const isMicCaptureMuted = () => micManualMuted || micAutoMuted;
	const isMediaRecorderRecording = () => mediaRecorder?.state === 'recording';
	const getAudioTrackStates = () =>
		audioStream?.getAudioTracks().map((track) => ({
			enabled: track.enabled,
			muted: track.muted,
			readyState: track.readyState
		})) ?? [];
	const hasLiveAudioInput = () =>
		getAudioTrackStates().some(
			(track) => track.enabled && !track.muted && track.readyState === 'live'
		);
	const isMicCaptureReady = () =>
		Boolean(mediaRecorder) && hasLiveAudioInput() && (!useWebStt || Boolean(speechRecognition));

	$: isMuted = micManualMuted || micAutoMuted;
	$: statusText = (() => {
		if (loading) {
			return $i18n.t('Thinking...');
		}
		if (isMuted) {
			return micAutoMuted ? $i18n.t('Microphone auto-muted') : $i18n.t('Microphone muted');
		}
		if (assistantSpeaking) {
			return $i18n.t('Tap to interrupt');
		}
		return $i18n.t('Listening...');
	})();
	$: muteButtonLabel = isMuted ? $i18n.t('Unmute microphone') : $i18n.t('Mute microphone');
	$: muteIndicatorText = micAutoMuted ? $i18n.t('Auto-muted') : $i18n.t('Muted');
	$: muteButtonClasses = isMuted
		? 'bg-red-600 text-white border-red-600 ring-2 ring-red-200/80 dark:ring-red-900/50 hover:bg-red-500'
		: 'bg-gray-200 text-gray-900 dark:bg-gray-800 dark:text-white border-gray-300 dark:border-gray-700 hover:bg-gray-300 dark:hover:bg-gray-700';
	$: muteIndicatorClasses = isMuted
		? 'text-red-100/90 dark:text-red-100/90'
		: 'text-gray-500 dark:text-gray-400';

	const waitForSpeechRecognitionEnd = () =>
		new Promise((resolve) => {
			speechEndResolver = resolve;
		});

	const stopSpeechRecognition = async () => {
		if (!speechRecognition) {
			return;
		}

		const stoppedAt = performance.now();
		const endPromise = waitForSpeechRecognitionEnd();
		logVoiceTrace('stt:browser:stop', { request: 'stop' });

		try {
			speechRecognition.stop();
		} catch (error) {
			console.error('Error stopping speech recognition:', error);
		}

		await Promise.race([endPromise, sleep(500)]);
		logVoiceTrace('stt:browser:stop:done', {
			durationMs: Math.round(performance.now() - stoppedAt)
		});
		speechRecognition = null;
	};

	$: supportsBrowserStt =
		typeof window !== 'undefined' &&
		('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
	$: settingsSttEngine = $settings?.audio?.stt?.engine ?? '';
	$: configSttEngine = $config?.audio?.stt?.engine ?? '';
	$: effectiveSttEngine = settingsSttEngine || configSttEngine;
	$: useWebStt = supportsBrowserStt && !$isApp && effectiveSttEngine === 'web';

	let videoInputDevices = [];
	let selectedVideoInputDeviceId = null;

	const getVideoInputDevices = async () => {
		const devices = await navigator.mediaDevices.enumerateDevices();
		videoInputDevices = devices.filter((device) => device.kind === 'videoinput');

		if (navigator.mediaDevices.getDisplayMedia) {
			videoInputDevices = [
				...videoInputDevices,
				{
					deviceId: 'screen',
					label: 'Screen Share'
				}
			];
		}

		console.log(videoInputDevices);
		if (selectedVideoInputDeviceId === null && videoInputDevices.length > 0) {
			selectedVideoInputDeviceId = videoInputDevices[0].deviceId;
		}
	};

	const startCamera = async () => {
		await getVideoInputDevices();

		if (cameraStream === null) {
			camera = true;
			await tick();
			try {
				await startVideoStream();
			} catch (err) {
				console.error('Error accessing webcam: ', err);
			}
		}
	};

	const startVideoStream = async () => {
		const video = document.getElementById('camera-feed');
		if (video) {
			if (selectedVideoInputDeviceId === 'screen') {
				cameraStream = await navigator.mediaDevices.getDisplayMedia({
					video: {
						cursor: 'always'
					},
					audio: false
				});
			} else {
				cameraStream = await navigator.mediaDevices.getUserMedia({
					video: {
						deviceId: selectedVideoInputDeviceId ? { exact: selectedVideoInputDeviceId } : undefined
					}
				});
			}

			if (cameraStream) {
				await getVideoInputDevices();
				video.srcObject = cameraStream;
				await video.play();
			}
		}
	};

	const stopVideoStream = async () => {
		if (cameraStream) {
			const tracks = cameraStream.getTracks();
			tracks.forEach((track) => track.stop());
		}

		cameraStream = null;
	};

	const takeScreenshot = () => {
		const video = document.getElementById('camera-feed');
		const canvas = document.getElementById('camera-canvas');

		if (!canvas) {
			return;
		}

		const context = canvas.getContext('2d');

		// Make the canvas match the video dimensions
		canvas.width = video.videoWidth;
		canvas.height = video.videoHeight;

		// Draw the image from the video onto the canvas
		context.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);

		// Convert the canvas to a data base64 URL and console log it
		const dataURL = canvas.toDataURL('image/png');
		console.log(dataURL);

		return dataURL;
	};

	const stopCamera = async () => {
		await stopVideoStream();
		camera = false;
	};

	const MIN_DECIBELS = -55;
	const VISUALIZER_BUFFER_LENGTH = 300;
	const SPEECH_RMS_THRESHOLD = 0.03;
	const SILENCE_TIMEOUT_MS = 2000;
	const POST_ASSISTANT_RESUME_GUARD_MS = 1400;
	const POST_ASSISTANT_QUIET_READY_MS = 800;
	const TTS_MONITOR_POLL_INTERVAL_MS = 10;
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	let assistantOutputGuardActive = false;
	let suppressSpeechUntilMs = 0;
	let suppressSpeechLogged = false;
	let requirePostAssistantQuiet = false;
	let requirePostAssistantQuietLogged = false;
	let postAssistantQuietStartedAt: number | null = null;
	const getRecorderMimeType = () => {
		try {
			return mediaRecorder?.mimeType || 'audio/webm';
		} catch (_error) {
			return 'audio/webm';
		}
	};
	const queueEmojiLookup = (content: string, cacheKey: string) => {
		if (!($settings?.showEmojiInCall ?? false) || !content || emojiCache.has(cacheKey)) {
			return;
		}

		void generateEmoji(localStorage.token, modelId, content, chatId)
			.then((generatedEmoji) => {
				if (generatedEmoji) {
					emojiCache.set(cacheKey, generatedEmoji);
				}
			})
			.catch((error) => {
				console.error(error);
			});
	};

	const getAudioMimeTypeFromResponse = (contentType: string | null) => {
		const rawType = contentType?.split(';')[0]?.trim().toLowerCase() ?? 'audio/mpeg';
		if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(rawType)) {
			return rawType;
		}

		return 'audio/mpeg';
	};

	const waitForSourceBufferUpdateEnd = async (sourceBuffer: SourceBuffer) => {
		if (!sourceBuffer.updating) {
			return;
		}

		await new Promise<void>((resolve, reject) => {
			const onUpdateEnd = () => {
				sourceBuffer.removeEventListener('updateend', onUpdateEnd);
				sourceBuffer.removeEventListener('error', onError);
				resolve();
			};
			const onError = () => {
				sourceBuffer.removeEventListener('updateend', onUpdateEnd);
				sourceBuffer.removeEventListener('error', onError);
				reject(new Error('MediaSource source buffer update failed'));
			};

			sourceBuffer.addEventListener('updateend', onUpdateEnd, { once: true });
			sourceBuffer.addEventListener('error', onError, { once: true });
		});
	};

	const createStreamingAudioFromResponse = async (
		res: Response,
		context: Record<string, unknown> = {}
	): Promise<Audio> => {
		const responseDetail = {
			...context,
			...summarizeAudioResponse(res),
			support: getAudioSupportSnapshot(res.headers.get('content-type'))
		};
		reportAudioDebug({ stage: 'tts:create-audio:response', detail: responseDetail });

		if (typeof MediaSource === 'undefined' || !res.body || !res.body.getReader) {
			const blob = await res.blob();
			reportAudioDebug({
				stage: 'tts:create-audio:blob-fallback',
				detail: {
					...responseDetail,
					reason: 'no-media-source-or-stream',
					...(await summarizeAudioBlob(blob, res.headers.get('content-type')))
				}
			});
			const audio = new Audio(URL.createObjectURL(blob));
			audio.preload = 'auto';
			return audio;
		}

		const mimeType = getAudioMimeTypeFromResponse(res.headers.get('content-type'));
		reportAudioDebug({
			stage: 'tts:create-audio:streaming-decision',
			detail: {
				...responseDetail,
				selectedMimeType: mimeType,
				selectedSupport: getAudioSupportSnapshot(mimeType)
			}
		});

		if (!MediaSource.isTypeSupported(mimeType)) {
			const blob = await res.blob();
			reportAudioDebug({
				stage: 'tts:create-audio:blob-fallback',
				detail: {
					...responseDetail,
					reason: 'selected-mime-unsupported',
					selectedMimeType: mimeType,
					selectedSupport: getAudioSupportSnapshot(mimeType),
					...(await summarizeAudioBlob(blob, res.headers.get('content-type')))
				}
			});
			const audio = new Audio(URL.createObjectURL(blob));
			audio.preload = 'auto';
			return audio;
		}

		const mediaSource = new MediaSource();
		const mediaSourceUrl = URL.createObjectURL(mediaSource);
		const audio = new Audio(mediaSourceUrl);
		const reader = res.body.getReader();
		let sourceBuffer: SourceBuffer | null = null;
		let resolved = false;
		let chunkCount = 0;
		let totalBytes = 0;

		const ready = new Promise<Audio>((resolve, reject) => {
			const finalize = () => {
				if (!resolved) {
					resolved = true;
					resolve(audio);
				}
			};

			const cleanup = () => {
				mediaSource.removeEventListener('sourceopen', onSourceOpen);
				mediaSource.removeEventListener('sourceended', onSourceEnded);
				mediaSource.removeEventListener('error', onSourceError);
				audio.removeEventListener('error', onAudioError);
			};

			const onSourceOpen = async () => {
				try {
					reportAudioDebug({
						stage: 'tts:create-audio:media-source-open',
						detail: { ...responseDetail, selectedMimeType: mimeType, mediaSourceUrl }
					});
					sourceBuffer = mediaSource.addSourceBuffer(mimeType);

					while (true) {
						const { done, value } = await reader.read();
						if (done) {
							reportAudioDebug({
								stage: 'tts:create-audio:stream-complete',
								detail: {
									...responseDetail,
									selectedMimeType: mimeType,
									chunkCount,
									totalBytes
								}
							});
							if (mediaSource.readyState === 'open') {
								mediaSource.endOfStream();
							}
							break;
						}

						if (!value || value.byteLength === 0) {
							continue;
						}

						chunkCount += 1;
						totalBytes += value.byteLength;
						if (chunkCount === 1) {
							reportAudioDebug({
								stage: 'tts:create-audio:first-chunk',
								detail: {
									...responseDetail,
									selectedMimeType: mimeType,
									firstChunkBytes: value.byteLength
								}
							});
						}

						while (sourceBuffer.updating) {
							await waitForSourceBufferUpdateEnd(sourceBuffer);
						}

						sourceBuffer.appendBuffer(value);
						finalize();
						await waitForSourceBufferUpdateEnd(sourceBuffer);
					}
				} catch (error) {
					reportAudioDebug({
						stage: 'tts:create-audio:stream-error',
						detail: {
							...responseDetail,
							selectedMimeType: mimeType,
							chunkCount,
							totalBytes,
							error: `${error}`
						}
					});
					cleanup();
					reject(error as Error);
				}
			};

			const onSourceEnded = () => {
				reportAudioDebug({
					stage: 'tts:create-audio:media-source-ended',
					detail: {
						...responseDetail,
						selectedMimeType: mimeType,
						chunkCount,
						totalBytes
					}
				});
				finalize();
				cleanup();
			};

			const onSourceError = (error: Event) => {
				reportAudioDebug({
					stage: 'tts:create-audio:media-source-error',
					detail: {
						...responseDetail,
						selectedMimeType: mimeType,
						chunkCount,
						totalBytes,
						error: `${error}`,
						readyState: mediaSource.readyState
					}
				});
				cleanup();
				reject(new Error(`MediaSource error: ${String(error)}`));
			};

			const onAudioError = () => {
				reportAudioDebug({
					stage: 'tts:create-audio:audio-init-error',
					detail: {
						...responseDetail,
						selectedMimeType: mimeType,
						chunkCount,
						totalBytes,
						error: describeMediaError(audio.error)
					}
				});
				cleanup();
				reject(new Error('Audio playback initialization failed'));
			};

			mediaSource.addEventListener('sourceopen', onSourceOpen, { once: true });
			mediaSource.addEventListener('sourceended', onSourceEnded, { once: true });
			mediaSource.addEventListener('error', onSourceError, { once: true });
			audio.addEventListener('error', onAudioError, { once: true });
		});

		audio.preload = 'auto';
		return ready;
	};

	const transcribeHandler = async (audioBlob) => {
		// Create a blob from the audio chunks
		await tick();
		const ext = (audioBlob?.type || '').includes('webm') ? 'webm' : 'wav';
		const file = blobToFile(audioBlob, `recording.${ext}`);
		if (file.size <= 0) {
			logVoiceTrace('stt:upload:skip-empty', {
				sizeBytes: file.size,
				path: 'server'
			});
			return;
		}

		const sttStart = performance.now();
		logVoiceTrace('stt:upload:start', {
			sizeBytes: file.size,
			path: 'server'
		});

		const res = await transcribeAudio(
			localStorage.token,
			file,
			$settings?.audio?.stt?.language
		).catch((error) => {
			toast.error(`${error}`);
			return null;
		});

		if (res) {
			logVoiceTrace('stt:response:done', {
				durationMs: Math.round(performance.now() - sttStart),
				textLength: res.text?.length ?? 0
			});
			console.log(res.text);

			if (res.text !== '') {
				const _responses = await submitPrompt(res.text, { _raw: true });
				console.log(_responses);
			}
		}
	};

	const stopRecordingCallback = async (_continue = true) => {
		if ($showCallOverlay) {
			console.log('%c%s', 'color: red; font-size: 20px;', '🚨 stopRecordingCallback 🚨');

			// deep copy the audioChunks array
			const _audioChunks = audioChunks.slice(0);
			const hasCapturedAudio = _audioChunks.some((chunk) => chunk?.size > 0);

			if (useWebStt) {
				await stopSpeechRecognition();
			}

			const capturedTranscript = transcription.trim();
			const suppressCapturedInput =
				isAssistantOutputSuppressed() ||
				(assistantSpeaking && !($settings?.voiceInterruption ?? false));
			const shouldSubmitCapturedInput =
				!suppressCapturedInput &&
				(confirmed || (useWebStt ? capturedTranscript.length > 0 : hasCapturedAudio));

			audioChunks = [];
			mediaRecorder = false;

			if (
				suppressCapturedInput &&
				(confirmed || capturedTranscript.length > 0 || hasCapturedAudio)
			) {
				logVoiceTrace('stt:upload:skip-suppressed', {
					assistantOutputGuardActive,
					sharedAssistantOutputGuardActive,
					assistantSpeaking,
					chatStreaming,
					confirmed,
					hasCapturedAudio,
					capturedTranscriptLength: capturedTranscript.length,
					remainingResumeGuardMs: Math.max(
						0,
						Math.round(
							Math.max(suppressSpeechUntilMs, sharedSuppressSpeechUntilMs) - performance.now()
						)
					)
				});
				confirmed = false;
				transcription = '';
			}

			if (_continue && !isMicCaptureMuted() && !shouldSubmitCapturedInput) {
				startRecording();
			}

			if (shouldSubmitCapturedInput) {
				loading = true;
				emoji = null;

				if (cameraStream) {
					const imageUrl = takeScreenshot();

					files = [
						{
							type: 'image',
							url: imageUrl
						}
					];
				}

				if (useWebStt) {
					transcription = '';

					if (capturedTranscript) {
						const _responses = await submitPrompt(capturedTranscript, { _raw: true });
						console.log(_responses);
					}
				} else {
					const audioBlob = new Blob(_audioChunks, { type: getRecorderMimeType() });
					await transcribeHandler(audioBlob);
				}

				confirmed = false;
				loading = false;
			}
		} else {
			audioChunks = [];
			mediaRecorder = false;

			if (audioStream) {
				const tracks = audioStream.getTracks();
				tracks.forEach((track) => track.stop());
			}
			audioStream = null;
		}
	};

	let startRecordingPromise: Promise<void> | null = null;

	const startRecordingInner = async () => {
		if ($showCallOverlay) {
			if (isMicCaptureReady()) {
				logVoiceTrace('mic:start:skip-ready', {
					mediaRecorderState: mediaRecorder?.state ?? null,
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				return;
			}

			if (mediaRecorder && mediaRecorder.state !== 'inactive') {
				mediaRecorder.onstop = null;
				mediaRecorder.stop();
				mediaRecorder = false;
			}

			if (audioStream && !hasLiveAudioInput()) {
				audioStream.getAudioTracks().forEach((track) => track.stop());
				audioStream = null;
			}

			if (!audioStream) {
				audioStream = await navigator.mediaDevices.getUserMedia({
					audio: {
						echoCancellation: true,
						noiseSuppression: true,
						autoGainControl: true
					}
				});
			}
			mediaRecorder = new MediaRecorder(audioStream);
			logVoiceTrace('mic:recorder:create', {
				state: mediaRecorder.state,
				audioTrackStates: getAudioTrackStates(),
				useWebStt,
				hasSpeechRecognition: Boolean(speechRecognition)
			});

			mediaRecorder.onstart = () => {
				console.log('Recording started');
				logVoiceTrace('mic:recorder:start', {
					state: mediaRecorder?.state ?? null,
					muted: isMicCaptureMuted(),
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				audioChunks = [];
			};

			mediaRecorder.ondataavailable = (event) => {
				if (hasStartedSpeaking) {
					audioChunks.push(event.data);
				}
			};

			mediaRecorder.onstop = (e) => {
				console.log('Recording stopped', audioStream, e);
				stopRecordingCallback();
			};

			if (useWebStt && !speechRecognition) {
				transcription = '';
				const webSttStartedAt = performance.now();
				const recognition = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
				speechRecognition = recognition;
				recognition.continuous = true;
				recognition.interimResults = true;

				if ($settings?.audio?.stt?.language) {
					recognition.lang = $settings.audio.stt.language;
				}

				logVoiceTrace('stt:browser:start', {
					language: recognition.lang
				});

				recognition.onresult = async (event) => {
					const latestResult = event.results[event.results.length - 1];
					if (latestResult?.isFinal) {
						const transcript = latestResult[0]?.transcript ?? '';
						transcription = `${transcription}${transcript}`;
						logVoiceTrace('stt:browser:result', {
							transcriptLength: transcript.length,
							totalLength: transcription.length,
							durationMs: Math.round(performance.now() - webSttStartedAt)
						});
					}

					await tick();
				};

				recognition.onend = () => {
					logVoiceTrace('stt:browser:end', {
						durationMs: Math.round(performance.now() - webSttStartedAt),
						totalLength: transcription.length
					});
					if (speechRecognition === recognition) {
						speechRecognition = null;
					}
					if (speechEndResolver) {
						speechEndResolver();
						speechEndResolver = null;
					}
				};

				recognition.onerror = (event) => {
					console.log(event);
					logVoiceTrace('stt:browser:error', {
						error: event?.error,
						message: event?.message
					});
					if (event?.error !== 'aborted') {
						toast.error($i18n.t(`Speech recognition error: {{error}}`, { error: event.error }));
					}
					stopAudioStream();
				};

				recognition.start();
			}

			analyseAudio(audioStream);
		}
	};

	const startRecording = async () => {
		if (startRecordingPromise) {
			logVoiceTrace('mic:start:skip-inflight', {
				mediaRecorderState: mediaRecorder?.state ?? null,
				audioTrackStates: getAudioTrackStates(),
				useWebStt,
				hasSpeechRecognition: Boolean(speechRecognition)
			});
			return startRecordingPromise;
		}

		startRecordingPromise = startRecordingInner().finally(() => {
			startRecordingPromise = null;
		});

		return startRecordingPromise;
	};

	const pauseMicCapture = async () => {
		try {
			const recorder = mediaRecorder;
			mediaRecorder = false;

			if (recorder) {
				recorder.onstop = null;
			}

			if (recorder && recorder.state !== 'inactive') {
				recorder.stop();
			}

			if (audioStream) {
				const audioTrackStates = getAudioTrackStates();
				audioStream.getAudioTracks().forEach((track) => {
					track.enabled = false;
					track.stop();
				});
				audioStream = null;
				logVoiceTrace('mic:pause:stop-tracks', {
					previousAudioTrackStates: audioTrackStates
				});
			}
		} catch (error) {
			console.log('Error pausing mic capture:', error);
		}

		await stopSpeechRecognition();
	};

	const stopAudioStream = async () => {
		try {
			if (mediaRecorder) {
				mediaRecorder.stop();
			}
		} catch (error) {
			console.log('Error stopping audio stream:', error);
		}

		await stopSpeechRecognition();

		if (!audioStream) return;

		audioStream.getAudioTracks().forEach(function (track) {
			track.stop();
		});

		audioStream = null;
	};

	// Function to calculate the RMS level from time domain data
	const calculateRMS = (data: Uint8Array) => {
		let sumSquares = 0;
		for (let i = 0; i < data.length; i++) {
			const normalizedValue = (data[i] - 128) / 128; // Normalize the data
			sumSquares += normalizedValue * normalizedValue;
		}
		return Math.sqrt(sumSquares / data.length);
	};

	const analyseAudio = (stream) => {
		const audioContext = new AudioContext();
		const audioStreamSource = audioContext.createMediaStreamSource(stream);

		const analyser = audioContext.createAnalyser();
		analyser.minDecibels = MIN_DECIBELS;
		audioStreamSource.connect(analyser);

		const bufferLength = analyser.frequencyBinCount;

		const domainData = new Uint8Array(bufferLength);
		const timeDomainData = new Uint8Array(analyser.fftSize);

		let lastSoundTime = Date.now();
		hasStartedSpeaking = false;

		console.log('🔊 Sound detection started', lastSoundTime, hasStartedSpeaking);

		const detectSound = () => {
			const processFrame = () => {
				if (!mediaRecorder || !$showCallOverlay) {
					return;
				}

				if (isMicCaptureMuted()) {
					hasStartedSpeaking = false;
					window.requestAnimationFrame(processFrame);
					return;
				}

				if (isAssistantOutputSuppressed()) {
					clearCapturedSpeechState();
					lastSoundTime = Date.now();
					if (!suppressSpeechLogged) {
						suppressSpeechLogged = true;
						logVoiceTrace('mic:resume:guard:suppress', {
							assistantOutputGuardActive,
							sharedAssistantOutputGuardActive,
							remainingMs: assistantOutputGuardActive
								? null
								: Math.round(
										Math.max(suppressSpeechUntilMs, sharedSuppressSpeechUntilMs) - performance.now()
									),
							mediaRecorderState: mediaRecorder?.state ?? null,
							audioTrackStates: getAudioTrackStates()
						});
					}
					window.requestAnimationFrame(processFrame);
					return;
				}

				if (suppressSpeechUntilMs !== 0) {
					logVoiceTrace('mic:resume:guard:end', {
						mediaRecorderState: mediaRecorder?.state ?? null,
						audioTrackStates: getAudioTrackStates()
					});
					suppressSpeechUntilMs = 0;
					suppressSpeechLogged = false;
				}

				if (assistantSpeaking && !($settings?.voiceInterruption ?? false)) {
					// Mute the audio if the assistant is speaking
					analyser.maxDecibels = 0;
					analyser.minDecibels = -1;
				} else {
					analyser.minDecibels = MIN_DECIBELS;
					analyser.maxDecibels = -30;
				}

				analyser.getByteTimeDomainData(timeDomainData);
				analyser.getByteFrequencyData(domainData);

				// RMS is a better speech signal than raw frequency-bin presence, which often
				// never reaches absolute zero on live microphone streams.
				rmsLevel = calculateRMS(timeDomainData);
				const hasSound = rmsLevel >= SPEECH_RMS_THRESHOLD;
				if (requirePostAssistantQuiet) {
					if (hasSound) {
						postAssistantQuietStartedAt = null;
						clearCapturedSpeechState();
						lastSoundTime = Date.now();
						if (!requirePostAssistantQuietLogged) {
							requirePostAssistantQuietLogged = true;
							logVoiceTrace('mic:resume:quiet-wait', {
								rmsLevel,
								threshold: SPEECH_RMS_THRESHOLD,
								quietRequiredMs: POST_ASSISTANT_QUIET_READY_MS,
								mediaRecorderState: mediaRecorder?.state ?? null,
								audioTrackStates: getAudioTrackStates()
							});
						}
						window.requestAnimationFrame(processFrame);
						return;
					}

					const now = performance.now();
					postAssistantQuietStartedAt ??= now;
					const quietDurationMs = now - postAssistantQuietStartedAt;
					if (quietDurationMs < POST_ASSISTANT_QUIET_READY_MS) {
						window.requestAnimationFrame(processFrame);
						return;
					}

					requirePostAssistantQuiet = false;
					requirePostAssistantQuietLogged = false;
					postAssistantQuietStartedAt = null;
					logVoiceTrace('mic:resume:quiet-ready', {
						rmsLevel,
						threshold: SPEECH_RMS_THRESHOLD,
						quietDurationMs: Math.round(quietDurationMs),
						quietRequiredMs: POST_ASSISTANT_QUIET_READY_MS,
						mediaRecorderState: mediaRecorder?.state ?? null,
						audioTrackStates: getAudioTrackStates()
					});
				}

					if (hasSound) {
						// BIG RED TEXT
						console.log('%c%s', 'color: red; font-size: 20px;', '🔊 Sound detected');
						if (mediaRecorder && !isMediaRecorderRecording() && hasLiveAudioInput()) {
							try {
								mediaRecorder.start();
							} catch (error) {
								logVoiceTrace('mic:recorder:start-error', {
									error: `${error}`,
									mediaRecorderState: mediaRecorder?.state ?? null,
									audioTrackStates: getAudioTrackStates(),
									useWebStt,
									hasSpeechRecognition: Boolean(speechRecognition)
								});
								window.requestAnimationFrame(processFrame);
								return;
							}
						}

						if (!hasStartedSpeaking) {
						hasStartedSpeaking = true;
						stopAllAudio();
					}

					lastSoundTime = Date.now();
				}

				// Start silence detection only after initial speech has been detected.
				if (hasStartedSpeaking && Date.now() - lastSoundTime > SILENCE_TIMEOUT_MS) {
					confirmed = true;
					micAutoMuted = true;
					micManualMuted = false;

					if (mediaRecorder) {
						console.log('%c%s', 'color: red; font-size: 20px;', '🔇 Silence detected');
						mediaRecorder.stop();
						return;
					}
				}

				window.requestAnimationFrame(processFrame);
			};

			window.requestAnimationFrame(processFrame);
		};

		detectSound();
	};

	let finishedMessages = {};
	let currentMessageId = null;
	let currentUtterance = null;
	let currentPlaybackAudio: HTMLAudioElement | null = null;

	// Get voice: model-specific > user settings > config default
	const getVoiceId = () => {
		// Check for model-specific TTS voice first
		if (model?.info?.meta?.tts?.voice) {
			return model.info.meta.tts.voice;
		}
		// Fall back to user settings or config default
		if ($settings?.audio?.tts?.defaultVoice === $config.audio.tts.voice) {
			return $settings?.audio?.tts?.voice ?? $config?.audio?.tts?.voice;
		}
		return $config?.audio?.tts?.voice;
	};

	const speakSpeechSynthesisHandler = (content) => {
		if ($showCallOverlay) {
			return new Promise((resolve) => {
				let voices = [];
				const getVoicesLoop = setInterval(async () => {
					voices = await speechSynthesis.getVoices();
					if (voices.length > 0) {
						clearInterval(getVoicesLoop);

						const voiceId = getVoiceId();
						const voice = voices?.filter((v) => v.voiceURI === voiceId)?.at(0) ?? undefined;

						currentUtterance = new SpeechSynthesisUtterance(content);
						currentUtterance.rate = $settings.audio?.tts?.playbackRate ?? 1;

						if (voice) {
							currentUtterance.voice = voice;
						}

						speechSynthesis.speak(currentUtterance);
						currentUtterance.onend = (e) => {
							resolve(e);
						};
					}
				}, 100);
			});
		} else {
			return Promise.resolve();
		}
	};

	const describeAudioElement = (audioElement: HTMLAudioElement | null) =>
		audioElement
			? {
					src: audioElement.src,
					currentSrc: audioElement.currentSrc,
					paused: audioElement.paused,
					muted: audioElement.muted,
					ended: audioElement.ended,
					readyState: audioElement.readyState,
					networkState: audioElement.networkState,
					currentTime: audioElement.currentTime,
					duration: Number.isFinite(audioElement.duration) ? audioElement.duration : null,
					playbackRate: audioElement.playbackRate,
					volume: audioElement.volume,
					error: audioElement.error?.message ?? null
				}
			: null;

	const playAudio = (audio: HTMLAudioElement) => {
		if ($showCallOverlay) {
			return new Promise((resolve) => {
				if (audio) {
					if (currentPlaybackAudio && currentPlaybackAudio !== audio) {
						currentPlaybackAudio.pause();
						currentPlaybackAudio.currentTime = 0;
					}

					currentPlaybackAudio = audio;
					audio.pause();
					audio.currentTime = 0;
					audio.muted = true;
					audio.playbackRate = $settings.audio?.tts?.playbackRate ?? 1;
					logVoiceTrace('tts:play:browser:state', {
						stage: 'before-play',
						audio: describeAudioElement(audio)
					});

					audio
						.play()
						.then(() => {
							audio.muted = false;
							logVoiceTrace('tts:play:browser:state', {
								stage: 'play-resolved',
								audio: describeAudioElement(audio)
							});
						})
						.catch((error) => {
							console.error(error);
							logVoiceTrace('tts:play:browser:state', {
								stage: 'play-rejected',
								error: `${error}`,
								audio: describeAudioElement(audio)
							});
							resolve(error);
						});

					audio.onended = (e) => {
						if (currentPlaybackAudio === audio) {
							currentPlaybackAudio = null;
						}
						logVoiceTrace('tts:play:browser:state', {
							stage: 'ended',
							audio: describeAudioElement(audio)
						});
						resolve(e);
					};
				} else {
					logVoiceTrace('tts:play:browser:state', {
						stage: 'missing-audio-element'
					});
					resolve(null);
				}
			});
		} else {
			return Promise.resolve();
		}
	};

	const stopAllAudio = async () => {
		assistantSpeaking = false;
		interrupted = true;

		if (chatStreaming) {
			stopResponse();
		}

		if (currentUtterance) {
			speechSynthesis.cancel();
			currentUtterance = null;
		}

		if (currentPlaybackAudio) {
			currentPlaybackAudio.muted = true;
			currentPlaybackAudio.pause();
			currentPlaybackAudio.currentTime = 0;
			currentPlaybackAudio = null;
		}

		const audioElement = document.getElementById('audioElement');
		if (audioElement) {
			audioElement.muted = true;
			audioElement.pause();
			audioElement.currentTime = 0;
		}
	};

	let audioAbortController = new AbortController();

	// Audio cache map where key is the content and value is the generated audio object or browser-speech marker.
	const audioCache = new Map<string, Audio | true>();
	const audioInFlight = new Map<string, Promise<Audio | true | undefined>>();
	const emojiCache = new Map<string, string>();
	const getAudioCacheKey = (content: string, voiceId: string) => `${voiceId}:${content}`;

	type CallOverlayQueueItem = {
		content: string;
		cacheKey: string;
		voiceId: string;
		enqueuedAtMs: number;
	};

	let messages: Record<string, CallOverlayQueueItem[]> = {};

	const startAudioFetch = async (
		content: string,
		voiceId: string
	): Promise<Audio | true | undefined> => {
		const cacheKey = getAudioCacheKey(content, voiceId);
		queueEmojiLookup(content, cacheKey);

		if (audioCache.has(cacheKey)) {
			return audioCache.get(cacheKey);
		}

		if (audioInFlight.has(cacheKey)) {
			return audioInFlight.get(cacheKey);
		}

		const request = (async () => {
			let result: Audio | true | undefined;
			try {
				if ($settings.audio?.tts?.engine === 'browser-kokoro') {
					const url = await $TTSWorker
						.generate({
							text: content,
							voice: getVoiceId()
						})
						.catch((error) => {
							console.error(error);
							toast.error(`${error}`);
							return null;
						});

					if (url) {
						result = new Audio(url);
						audioCache.set(cacheKey, result);
					}
				} else if ($config.audio.tts.engine !== '') {
					const ttsRequestStart = performance.now();
					logVoiceTrace('tts:request:start', {
						contentLength: content.length,
						cacheKey
					});
					const requestTts = () =>
						synthesizeOpenAISpeech(localStorage.token, getVoiceId(), content).catch((error) => {
							console.error(error);
							return null;
						});

					const res = await requestTts();

					if (res) {
						logVoiceTrace('tts:response:headers', {
							cacheKey,
							contentLength: content.length,
							contentType: res.headers.get('content-type'),
							durationMs: Math.round(performance.now() - ttsRequestStart)
						});
						try {
							result = await createStreamingAudioFromResponse(res, {
								source: 'call-overlay',
								cacheKey,
								voiceId,
								inputLength: content.length
							});
						} catch (error) {
							console.error('Streaming TTS failed, falling back to buffered playback:', error);
							reportAudioDebug({
								stage: 'tts:create-audio:streaming-fallback',
								detail: {
									source: 'call-overlay',
									cacheKey,
									voiceId,
									inputLength: content.length,
									error: `${error}`
								}
							});
							const retryRes = await requestTts();
							if (retryRes) {
								const blob = await retryRes.blob();
								reportAudioDebug({
									stage: 'tts:create-audio:retry-blob',
									detail: {
										source: 'call-overlay',
										cacheKey,
										voiceId,
										inputLength: content.length,
										...summarizeAudioResponse(retryRes),
										...(await summarizeAudioBlob(blob, retryRes.headers.get('content-type')))
									}
								});
								const blobUrl = URL.createObjectURL(blob);
								result = new Audio(blobUrl);
							}
						}
						logVoiceTrace('tts:response:first-byte', {
							cacheKey,
							contentLength: content.length,
							durationMs: Math.round(performance.now() - ttsRequestStart)
						});
						audioCache.set(cacheKey, result);
					}
				} else {
					result = true;
					audioCache.set(cacheKey, result);
				}
			} catch (error) {
				console.error('Error synthesizing speech:', error);
			}
			return result;
		})();

		audioInFlight.set(cacheKey, request);

		try {
			return await request;
		} finally {
			audioInFlight.delete(cacheKey);
		}
	};

	const ensureAudioReady = async (item: CallOverlayQueueItem) => {
		const cached = audioCache.get(item.cacheKey);
		if (cached !== undefined) {
			return cached;
		}

		if (audioInFlight.has(item.cacheKey)) {
			await audioInFlight.get(item.cacheKey);
			return audioCache.get(item.cacheKey);
		}

		return startAudioFetch(item.content, item.voiceId);
	};

	const monitorAndPlayAudio = async (id, signal) => {
		while (!signal.aborted) {
			const queue = messages[id];

			if (!queue || queue.length === 0) {
				if (finishedMessages[id]) {
					assistantSpeaking = false;
					await releaseAutoMute();
					console.log(`Audio monitoring and playing stopped for message ID ${id}`);
					break;
				}

				await sleep(TTS_MONITOR_POLL_INTERVAL_MS);
				continue;
			}

			const item = queue.shift();
			if (!item || !item.content || !item.cacheKey) {
				continue;
			}

			if (($settings?.showEmojiInCall ?? false) && emojiCache.has(item.cacheKey)) {
				emoji = emojiCache.get(item.cacheKey);
			} else {
				emoji = null;
			}

			const fetchWaitStartedAt = performance.now();
			const audio = await ensureAudioReady(item);
			if (signal.aborted) {
				break;
			}

			if (audio === true) {
				await speakSpeechSynthesisHandler(item.content);
				logVoiceTrace('tts:play:browser', {
					contentLength: item.content.length,
					queueLatencyMs: Math.round(performance.now() - item.enqueuedAtMs),
					fetchMs: Math.round(performance.now() - fetchWaitStartedAt)
				});
			} else if (audio && audio instanceof Audio) {
				const ttsPlayStart = performance.now();
				console.log(
					'%c%s',
					'color: red; font-size: 20px;',
					`Playing audio for content: ${item.content}`
				);

				try {
					await playAudio(audio);
					logVoiceTrace('tts:play:audio', {
						contentLength: item.content.length,
						queueLatencyMs: Math.round(performance.now() - item.enqueuedAtMs),
						fetchMs: Math.round(performance.now() - fetchWaitStartedAt),
						durationMs: Math.round(performance.now() - ttsPlayStart)
					});
				} catch (error) {
					console.error('Error playing audio:', error);
					logVoiceTrace('tts:play:error', {
						contentLength: item.content.length,
						error: `${error}`
					});
				}
			}

			if (audio === undefined) {
				if (finishedMessages[id]) {
					console.log(`Audio for "${item.content}" unavailable after turn end; skipping.`);
				} else {
					// Cache miss despite waiting. Requeue and retry so we don't drop playback silently.
					queue.push(item);
					await sleep(TTS_MONITOR_POLL_INTERVAL_MS);
				}
			}
		}
	};

	const applyAutoMute = async () => {
		micAutoMuted = true;
		micManualMuted = false;
		assistantOutputGuardActive = true;
		sharedAssistantOutputGuardActive = true;
		suppressSpeechUntilMs = 0;
		sharedSuppressSpeechUntilMs = 0;
		suppressSpeechLogged = false;
		requirePostAssistantQuiet = false;
		requirePostAssistantQuietLogged = false;
		postAssistantQuietStartedAt = null;
		await pauseMicCapture();
	};

	const clearCapturedSpeechState = () => {
		audioChunks = [];
		confirmed = false;
		hasStartedSpeaking = false;
	};

	const startPostAssistantResumeGuard = () => {
		clearCapturedSpeechState();
		assistantOutputGuardActive = false;
		sharedAssistantOutputGuardActive = false;
		suppressSpeechUntilMs = performance.now() + POST_ASSISTANT_RESUME_GUARD_MS;
		sharedSuppressSpeechUntilMs = Math.max(sharedSuppressSpeechUntilMs, suppressSpeechUntilMs);
		suppressSpeechLogged = false;
		requirePostAssistantQuiet = true;
		requirePostAssistantQuietLogged = false;
		postAssistantQuietStartedAt = null;
		logVoiceTrace('mic:resume:guard:start', {
			durationMs: POST_ASSISTANT_RESUME_GUARD_MS,
			quietRequiredMs: POST_ASSISTANT_QUIET_READY_MS,
			audioTrackStates: getAudioTrackStates(),
			mediaRecorderState: mediaRecorder?.state ?? null
		});
	};

	const releaseAutoMute = async () => {
		if (!$showCallOverlay || micManualMuted) {
			logVoiceTrace('mic:resume:skip', {
				showCallOverlay: $showCallOverlay,
				micManualMuted,
				mediaRecorderState: mediaRecorder?.state ?? null
			});
			return;
		}

		const previousRecorderState = mediaRecorder?.state ?? null;
		assistantSpeaking = false;

		if (!isMicCaptureReady()) {
			logVoiceTrace('mic:resume:restart', {
				previousRecorderState,
				audioTrackStates: getAudioTrackStates(),
				useWebStt,
				hasSpeechRecognition: Boolean(speechRecognition)
			});
			try {
				await startRecording();
			} catch (error) {
				logVoiceTrace('mic:resume:error', {
					previousRecorderState,
					error: `${error}`,
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				return;
			}

			if (!isMicCaptureReady()) {
				logVoiceTrace('mic:resume:not-ready', {
					previousRecorderState,
					mediaRecorderState: mediaRecorder?.state ?? null,
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				return;
			}
		} else {
			logVoiceTrace('mic:resume:already-recording', {
				previousRecorderState,
				mediaRecorderState: mediaRecorder?.state ?? null,
				audioTrackStates: getAudioTrackStates(),
				useWebStt,
				hasSpeechRecognition: Boolean(speechRecognition)
			});
		}

		micAutoMuted = false;
		startPostAssistantResumeGuard();
	};

	const handleMicToggle = async () => {
		if (isMicCaptureMuted()) {
			micManualMuted = false;
			micAutoMuted = false;
			assistantOutputGuardActive = false;
			suppressSpeechUntilMs = 0;
			suppressSpeechLogged = false;
			requirePostAssistantQuiet = false;
			requirePostAssistantQuietLogged = false;
			postAssistantQuietStartedAt = null;
			await startRecording();
		} else {
			micManualMuted = true;
			micAutoMuted = false;
			assistantOutputGuardActive = false;
			suppressSpeechUntilMs = 0;
			suppressSpeechLogged = false;
			requirePostAssistantQuiet = false;
			requirePostAssistantQuietLogged = false;
			postAssistantQuietStartedAt = null;
			await pauseMicCapture();
		}
	};

	const chatStartHandler = async (e) => {
		const { id } = e.detail;
		logVoiceTrace('tts:stream:start', { id });

		chatStreaming = true;
		sharedAssistantOutputGuardActive = true;

		if (currentMessageId !== id) {
			console.log(`Received chat start event for message ID ${id}`);

			currentMessageId = id;
			if (audioAbortController) {
				audioAbortController.abort();
			}
			audioAbortController = new AbortController();

			assistantSpeaking = true;
			// Start monitoring and playing audio for the message ID
			monitorAndPlayAudio(id, audioAbortController.signal);
			await applyAutoMute();
		}
	};

	const chatEventHandler = async (e) => {
		const { id, content } = e.detail;
		// "id" here is message id
		// if "id" is not the same as "currentMessageId" then do not process
		// "content" here is a sentence from the assistant,
		// there will be many sentences for the same "id"

		if (currentMessageId === id) {
			logVoiceTrace('tts:stream:chunk', { id, contentLength: content?.length ?? 0 });
			console.log(`Received chat event for message ID ${id}: ${content}`);

			try {
				const sanitizedContent = removeAllDetails(
					typeof content === 'string' ? content : `${content ?? ''}`
				);
				if (!sanitizedContent) {
					return;
				}

				const contentValue = String(sanitizedContent).trim();
				const voiceId = getVoiceId();
				const cacheKey = getAudioCacheKey(contentValue, voiceId);
				const item = {
					content: contentValue,
					cacheKey,
					voiceId,
					enqueuedAtMs: performance.now()
				};

				if (messages[id] === undefined) {
					messages[id] = [item];
				} else {
					messages[id].push(item);
				}

				console.log(contentValue);

				startAudioFetch(contentValue, voiceId);
			} catch (error) {
				console.error('Failed to fetch or play audio:', error);
			}
		}
	};

	const chatFinishHandler = async (e) => {
		const { id, content } = e.detail;
		// "content" here is the entire message from the assistant
		logVoiceTrace('tts:stream:finish', {
			id,
			contentLength: (content || '').length
		});
		finishedMessages[id] = true;

		chatStreaming = false;
		if (currentMessageId !== id && sharedAssistantOutputGuardActive && !micManualMuted) {
			assistantSpeaking = false;
			await releaseAutoMute();
		}
	};

	onMount(async () => {
		const setWakeLock = async () => {
			try {
				wakeLock = await navigator.wakeLock.request('screen');
			} catch (err) {
				// The Wake Lock request has failed - usually system related, such as battery.
				console.log(err);
			}

			if (wakeLock && typeof wakeLock.addEventListener === 'function') {
				// Add a listener to release the wake lock when the page is unloaded
				wakeLock.addEventListener('release', () => {
					// the wake lock has been released
					console.log('Wake Lock released');
				});
			}
		};

		const reconcileMicCapture = async (source: string) => {
			if (!$showCallOverlay || document.visibilityState !== 'visible' || assistantSpeaking) {
				return;
			}

			if (micManualMuted) {
				return;
			}

			if (micAutoMuted) {
				logVoiceTrace('mic:reconcile:release-auto-mute', {
					source,
					mediaRecorderState: mediaRecorder?.state ?? null,
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				await releaseAutoMute();
				return;
			}

			if (!isMicCaptureReady()) {
				logVoiceTrace('mic:reconcile:restart', {
					source,
					mediaRecorderState: mediaRecorder?.state ?? null,
					audioTrackStates: getAudioTrackStates(),
					useWebStt,
					hasSpeechRecognition: Boolean(speechRecognition)
				});
				await startRecording();
			}
		};

		const handleVisibilityChange = async () => {
			// Re-request the wake lock if the document becomes visible
			if (wakeLock !== null && document.visibilityState === 'visible') {
				await setWakeLock();
			}
			await reconcileMicCapture('visibilitychange');
		};

		const handleFocus = async () => {
			await reconcileMicCapture('focus');
		};

		if ('wakeLock' in navigator) {
			await setWakeLock();

			document.addEventListener('visibilitychange', handleVisibilityChange);
		}
		window.addEventListener('focus', handleFocus);

		model = $models.find((m) => m.id === modelId);

		const chatEventTarget =
			eventTarget && typeof eventTarget.addEventListener === 'function' ? eventTarget : null;

		chatEventTarget?.addEventListener('chat:start', chatStartHandler);
		chatEventTarget?.addEventListener('chat', chatEventHandler);
		chatEventTarget?.addEventListener('chat:finish', chatFinishHandler);

		if (isAssistantOutputSuppressed()) {
			micAutoMuted = true;
			assistantOutputGuardActive = sharedAssistantOutputGuardActive;
			logVoiceTrace('mic:mount:defer-start', {
				sharedAssistantOutputGuardActive,
				remainingResumeGuardMs: Math.max(
					0,
					Math.round(sharedSuppressSpeechUntilMs - performance.now())
				)
			});
		} else {
			startRecording();
		}

		return async () => {
			await stopAllAudio();

			stopAudioStream();

			chatEventTarget?.removeEventListener('chat:start', chatStartHandler);
			chatEventTarget?.removeEventListener('chat', chatEventHandler);
			chatEventTarget?.removeEventListener('chat:finish', chatFinishHandler);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
			window.removeEventListener('focus', handleFocus);

			audioAbortController.abort();
			await tick();

			await stopAllAudio();

			await stopRecordingCallback(false);
			await stopCamera();
		};
	});

	onDestroy(async () => {
		await stopAllAudio();
		await stopRecordingCallback(false);
		await stopCamera();

		await stopAudioStream();
		if (eventTarget && typeof eventTarget.removeEventListener === 'function') {
			eventTarget.removeEventListener('chat:start', chatStartHandler);
			eventTarget.removeEventListener('chat', chatEventHandler);
			eventTarget.removeEventListener('chat:finish', chatFinishHandler);
		}
		audioAbortController.abort();

		await tick();

		await stopAllAudio();
	});
</script>

{#if $showCallOverlay}
	{#if compact}
		<div
			id="compact-call-overlay"
			class="mx-auto mb-2 flex w-full max-w-5xl items-center gap-3 rounded-2xl border border-gray-200 bg-white px-3 py-2 text-gray-800 shadow-sm dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100"
		>
			<button
				type="button"
				class="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-gray-100 transition dark:bg-gray-800"
				on:click={() => {
					if (assistantSpeaking) {
						stopAllAudio();
					}
				}}
				aria-label={assistantSpeaking ? $i18n.t('Tap to interrupt') : $i18n.t('Voice mode')}
			>
				{#if emoji}
					<span class="text-xl">{emoji}</span>
				{:else if loading || assistantSpeaking}
					<svg
						class="size-5 text-gray-700 dark:text-gray-300"
						viewBox="0 0 24 24"
						fill="currentColor"
						xmlns="http://www.w3.org/2000/svg"
						><style>
							.spinner_qM83 {
								animation: spinner_8HQG 1.05s infinite;
							}
							.spinner_oXPr {
								animation-delay: 0.1s;
							}
							.spinner_ZTLf {
								animation-delay: 0.2s;
							}
							@keyframes spinner_8HQG {
								0%,
								57.14% {
									animation-timing-function: cubic-bezier(0.33, 0.66, 0.66, 1);
									transform: translate(0);
								}
								28.57% {
									animation-timing-function: cubic-bezier(0.33, 0, 0.66, 0.33);
									transform: translateY(-6px);
								}
								100% {
									transform: translate(0);
								}
							}
						</style><circle class="spinner_qM83" cx="4" cy="12" r="3" /><circle
							class="spinner_qM83 spinner_oXPr"
							cx="12"
							cy="12"
							r="3"
						/><circle class="spinner_qM83 spinner_ZTLf" cx="20" cy="12" r="3" /></svg
					>
				{:else}
					<div
						class="rounded-full bg-cover bg-center bg-no-repeat transition-all"
						style={`width: ${Math.max(22, Math.min(34, 22 + rmsLevel * 110))}px; height: ${Math.max(22, Math.min(34, 22 + rmsLevel * 110))}px; background-image: url('${WEBUI_API_BASE_URL}/models/model/profile/image?id=${model?.id}&lang=${$i18n.language}&voice=true');`}
					></div>
				{/if}
				<span
					class="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-white {assistantSpeaking
						? 'bg-sky-500'
						: loading
							? 'bg-yellow-500'
							: isMuted
								? 'bg-red-500'
								: 'bg-green-500'} dark:border-gray-900"
				></span>
			</button>

			<button
				type="button"
				class="min-w-0 flex-1 text-left"
				on:click={() => {
					if (assistantSpeaking) {
						stopAllAudio();
					}
				}}
			>
				<div class="truncate text-sm font-medium">{statusText}</div>
				<div class="mt-1 h-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
					<div
						class="h-full rounded-full transition-all {isMuted ? 'bg-red-500' : 'bg-green-500'}"
						style={`width: ${Math.max(8, Math.min(100, rmsLevel * 900))}%`}
					></div>
				</div>
			</button>

			{#if camera}
				<div class="hidden h-12 w-20 overflow-hidden rounded-xl bg-black sm:block">
					<!-- svelte-ignore a11y-media-has-caption -->
					<video
						id="camera-feed"
						autoplay
						class="h-full w-full object-cover object-center"
						playsinline
					></video>
					<canvas id="camera-canvas" style="display:none;"></canvas>
				</div>
			{/if}

			<div class="flex shrink-0 items-center gap-1">
				<Tooltip content={$i18n.t('Camera')}>
					<button
						class="rounded-full p-2 text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-gray-800 dark:hover:text-white"
						type="button"
						aria-label={camera ? $i18n.t('Stop camera') : $i18n.t('Camera')}
						on:click={async () => {
							if (camera) {
								stopCamera();
							} else {
								await navigator.mediaDevices.getUserMedia({ video: true });
								startCamera();
							}
						}}
						aria-pressed={camera}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
							stroke-width="1.8"
							stroke="currentColor"
							class="size-4"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="m15.75 10.5 4.72-4.72a.75.75 0 0 1 1.28.53v11.38a.75.75 0 0 1-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 0 0 2.25-2.25v-9a2.25 2.25 0 0 0-2.25-2.25h-9A2.25 2.25 0 0 0 2.25 7.5v9A2.25 2.25 0 0 0 4.5 18.75Z"
							/>
						</svg>
					</button>
				</Tooltip>

				<button
					type="button"
					class={`rounded-full border p-2 transition ${muteButtonClasses}`}
					on:click={handleMicToggle}
					aria-label={muteButtonLabel}
				>
					<MicSolid class="size-4" />
				</button>

				<button
					class="rounded-full bg-red-500 p-2 text-white transition hover:bg-red-600"
					on:click={async () => {
						await stopAudioStream();
						await stopVideoStream();

						showCallOverlay.set(false);
						dispatch('close');
					}}
					type="button"
					aria-label={$i18n.t('Close')}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 20 20"
						fill="currentColor"
						class="size-4"
					>
						<path
							d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"
						/>
					</svg>
				</button>
			</div>
		</div>
	{:else}
		<div class="max-w-lg w-full h-full max-h-[100dvh] flex flex-col justify-between p-3 md:p-6">
			{#if camera}
				<button
					type="button"
					class="flex justify-center items-center w-full h-20 min-h-20"
					on:click={() => {
						if (assistantSpeaking) {
							stopAllAudio();
						}
					}}
				>
					{#if emoji}
						<div
							class="  transition-all rounded-full"
							style="font-size:{rmsLevel * 100 > 4
								? '4.5'
								: rmsLevel * 100 > 2
									? '4.25'
									: rmsLevel * 100 > 1
										? '3.75'
										: '3.5'}rem;width: 100%; text-align:center;"
						>
							{emoji}
						</div>
					{:else if loading || assistantSpeaking}
						<svg
							class="size-12 text-gray-900 dark:text-gray-400"
							viewBox="0 0 24 24"
							fill="currentColor"
							xmlns="http://www.w3.org/2000/svg"
							><style>
								.spinner_qM83 {
									animation: spinner_8HQG 1.05s infinite;
								}
								.spinner_oXPr {
									animation-delay: 0.1s;
								}
								.spinner_ZTLf {
									animation-delay: 0.2s;
								}
								@keyframes spinner_8HQG {
									0%,
									57.14% {
										animation-timing-function: cubic-bezier(0.33, 0.66, 0.66, 1);
										transform: translate(0);
									}
									28.57% {
										animation-timing-function: cubic-bezier(0.33, 0, 0.66, 0.33);
										transform: translateY(-6px);
									}
									100% {
										transform: translate(0);
									}
								}
							</style><circle class="spinner_qM83" cx="4" cy="12" r="3" /><circle
								class="spinner_qM83 spinner_oXPr"
								cx="12"
								cy="12"
								r="3"
							/><circle class="spinner_qM83 spinner_ZTLf" cx="20" cy="12" r="3" /></svg
						>
					{:else}
						<div
							class=" {rmsLevel * 100 > 4
								? ' size-[4.5rem]'
								: rmsLevel * 100 > 2
									? ' size-16'
									: rmsLevel * 100 > 1
										? 'size-14'
										: 'size-12'}  transition-all rounded-full bg-cover bg-center bg-no-repeat"
							style={`background-image: url('${WEBUI_API_BASE_URL}/models/model/profile/image?id=${model?.id}&lang=${$i18n.language}&voice=true');`}
						></div>
					{/if}
					<!-- navbar -->
				</button>
			{/if}

			<div class="flex justify-center items-center flex-1 h-full w-full max-h-full">
				{#if !camera}
					<button
						type="button"
						on:click={() => {
							if (assistantSpeaking) {
								stopAllAudio();
							}
						}}
					>
						{#if emoji}
							<div
								class="  transition-all rounded-full"
								style="font-size:{rmsLevel * 100 > 4
									? '13'
									: rmsLevel * 100 > 2
										? '12'
										: rmsLevel * 100 > 1
											? '11.5'
											: '11'}rem;width:100%;text-align:center;"
							>
								{emoji}
							</div>
						{:else if loading || assistantSpeaking}
							<svg
								class="size-44 text-gray-900 dark:text-gray-400"
								viewBox="0 0 24 24"
								fill="currentColor"
								xmlns="http://www.w3.org/2000/svg"
								><style>
									.spinner_qM83 {
										animation: spinner_8HQG 1.05s infinite;
									}
									.spinner_oXPr {
										animation-delay: 0.1s;
									}
									.spinner_ZTLf {
										animation-delay: 0.2s;
									}
									@keyframes spinner_8HQG {
										0%,
										57.14% {
											animation-timing-function: cubic-bezier(0.33, 0.66, 0.66, 1);
											transform: translate(0);
										}
										28.57% {
											animation-timing-function: cubic-bezier(0.33, 0, 0.66, 0.33);
											transform: translateY(-6px);
										}
										100% {
											transform: translate(0);
										}
									}
								</style><circle class="spinner_qM83" cx="4" cy="12" r="3" /><circle
									class="spinner_qM83 spinner_oXPr"
									cx="12"
									cy="12"
									r="3"
								/><circle class="spinner_qM83 spinner_ZTLf" cx="20" cy="12" r="3" /></svg
							>
						{:else}
							<div
								class=" {rmsLevel * 100 > 4
									? ' size-52'
									: rmsLevel * 100 > 2
										? 'size-48'
										: rmsLevel * 100 > 1
											? 'size-44'
											: 'size-40'} transition-all rounded-full bg-cover bg-center bg-no-repeat"
								style={`background-image: url('${WEBUI_API_BASE_URL}/models/model/profile/image?id=${model?.id}&lang=${$i18n.language}&voice=true');`}
							></div>
						{/if}
					</button>
				{:else}
					<div
						class="relative flex video-container w-full max-h-full pt-2 pb-4 md:py-6 px-2 h-full"
					>
						<!-- svelte-ignore a11y-media-has-caption -->
						<video
							id="camera-feed"
							autoplay
							class="rounded-2xl h-full min-w-full object-cover object-center"
							playsinline
						></video>

						<canvas id="camera-canvas" style="display:none;"></canvas>

						<div class=" absolute top-4 md:top-8 left-4">
							<button
								type="button"
								aria-label={$i18n.t('Stop camera')}
								class="p-1.5 text-white cursor-pointer backdrop-blur-xl bg-black/10 rounded-full"
								on:click={() => {
									stopCamera();
								}}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 16 16"
									fill="currentColor"
									class="size-6"
								>
									<path
										d="M5.28 4.22a.75.75 0 0 0-1.06 1.06L6.94 8l-2.72 2.72a.75.75 0 1 0 1.06 1.06L8 9.06l2.72 2.72a.75.75 0 1 0 1.06-1.06L9.06 8l2.72-2.72a.75.75 0 0 0-1.06-1.06L8 6.94 5.28 4.22Z"
									/>
								</svg>
							</button>
						</div>
					</div>
				{/if}
			</div>

			<div class="flex justify-between items-center pb-2 w-full">
				<div>
					{#if camera}
						<VideoInputMenu
							devices={videoInputDevices}
							on:change={async (e) => {
								console.log(e.detail);
								selectedVideoInputDeviceId = e.detail;
								await stopVideoStream();
								await startVideoStream();
							}}
						>
							<button
								class=" p-3 rounded-full bg-gray-50 dark:bg-gray-900"
								type="button"
								aria-label={$i18n.t('Switch camera')}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="size-5"
								>
									<path
										fill-rule="evenodd"
										d="M15.312 11.424a5.5 5.5 0 0 1-9.201 2.466l-.312-.311h2.433a.75.75 0 0 0 0-1.5H3.989a.75.75 0 0 0-.75.75v4.242a.75.75 0 0 0 1.5 0v-2.43l.31.31a7 7 0 0 0 11.712-3.138.75.75 0 0 0-1.449-.39Zm1.23-3.723a.75.75 0 0 0 .219-.53V2.929a.75.75 0 0 0-1.5 0V5.36l-.31-.31A7 7 0 0 0 3.239 8.188a.75.75 0 1 0 1.448.389A5.5 5.5 0 0 1 13.89 6.11l.311.31h-2.432a.75.75 0 0 0 0 1.5h4.243a.75.75 0 0 0 .53-.219Z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</VideoInputMenu>
					{:else}
						<Tooltip content={$i18n.t('Camera')}>
							<button
								class=" p-3 rounded-full bg-gray-50 dark:bg-gray-900"
								type="button"
								aria-label={$i18n.t('Camera')}
								on:click={async () => {
									await navigator.mediaDevices.getUserMedia({ video: true });
									startCamera();
								}}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									fill="none"
									viewBox="0 0 24 24"
									stroke-width="1.5"
									stroke="currentColor"
									class="size-5"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z"
									/>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM18.75 10.5h.008v.008h-.008V10.5Z"
									/>
								</svg>
							</button>
						</Tooltip>
					{/if}
				</div>

				<div>
					<button
						type="button"
						on:click={() => {
							if (assistantSpeaking) {
								stopAllAudio();
							}
						}}
					>
						<div class="line-clamp-1 text-sm font-normal">
							{statusText}
						</div>
					</button>
				</div>
				<div>
					<button
						type="button"
						class={`px-3 py-2 rounded-full border transition flex items-center gap-2 ${muteButtonClasses}`}
						on:click={handleMicToggle}
						aria-label={muteButtonLabel}
					>
						<MicSolid class="size-4" />
						<div class="text-left leading-tight">
							<div class="text-xs font-semibold">{muteButtonLabel}</div>
							{#if isMuted}
								<div class={`text-[11px] ${muteIndicatorClasses}`}>{muteIndicatorText}</div>
							{/if}
						</div>
					</button>
				</div>

				<div>
					<button
						class=" p-3 rounded-full bg-gray-50 dark:bg-gray-900"
						aria-label={$i18n.t('Close voice mode')}
						on:click={async () => {
							await stopAudioStream();
							await stopVideoStream();

							console.log(audioStream);
							console.log(cameraStream);

							showCallOverlay.set(false);
							dispatch('close');
						}}
						type="button"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 20 20"
							fill="currentColor"
							class="size-5"
						>
							<path
								d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"
							/>
						</svg>
					</button>
				</div>
			</div>
		</div>
	{/if}
{/if}
