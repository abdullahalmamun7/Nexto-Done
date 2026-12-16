import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X,
  PhoneOff,
  RefreshCw,
  Mic,
  Check,
  Loader2,
  Globe,
  Smile,
  ChevronDown,
} from 'lucide-react';
import type { Message, RobotEmote, RobotState } from '../types';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';
import ErrorBoundary from './ErrorBoundary';
import { getClientSeal, withClientSealHeaders } from '../utils/clientSecurity';

interface VoiceAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  onVolumeChange?: (volume: number) => void;
  volume?: number;
  voiceName?: string;
  brightness?: number;
  emotes?: RobotEmote[];
}

type VoiceLang = 'bn-BD' | 'en-US';

const SPEECH_RMS_THRESHOLD = 0.015;
const BARGE_IN_RMS_THRESHOLD = 0.048;
const AUTO_SILENCE_MS = 1100;
const FALLBACK_SILENCE_MS = 1000;

function encodePcm16WavBase64(chunks: Int16Array[], sampleRate = 16000): string {
  let totalSamples = 0;
  for (const chunk of chunks) {
    totalSamples += chunk.length;
  }
  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const blockSize = 0x8000;
  for (let i = 0; i < bytes.length; i += blockSize) {
    const slice = bytes.subarray(i, Math.min(i + blockSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return window.btoa(binary);
}

const VoiceAssistant: React.FC<VoiceAssistantProps> = ({
  isOpen,
  onClose,
  onVolumeChange,
  volume: appVolume = 100,
  voiceName = 'Zephyr',
  brightness = DEFAULT_ROBOT_BRIGHTNESS,
  emotes = [],
}) => {
  const [isListening, setIsListening] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [manualTurnActive, setManualTurnActive] = useState(false);
  const [listeningVolume, setListeningVolume] = useState(0);
  const [speakingVolume, setSpeakingVolume] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [liveTranscript, setLiveTranscript] = useState('');
  const [nextoReply, setNextoReply] = useState('');
  const [speechLang, setSpeechLang] = useState<VoiceLang>('en-US');
  const [isLangMenuOpen, setIsLangMenuOpen] = useState(false);
  const [isEmoteMenuOpen, setIsEmoteMenuOpen] = useState(false);

  const [activeEmote, setActiveEmote] = useState<RobotEmote | null>(null);
  const [emoteTriggerId, setEmoteTriggerId] = useState(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const recorderProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const recorderSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<any>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const monitorRafRef = useRef<number>(0);
  const appVolumeRef = useRef<number>(appVolume);
  const voiceNameRef = useRef<string>(voiceName);
  const emotesRef = useRef<RobotEmote[]>(emotes);
  const isFallbackRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isThinkingRef = useRef<boolean>(false);
  const manualTurnActiveRef = useRef<boolean>(false);
  const isOpenRef = useRef<boolean>(isOpen);
  const sessionGenerationRef = useRef<number>(0);

  // Live WS turn-detection refs
  const hasSpokenInTurnRef = useRef<boolean>(false);
  const lastSpeechAtRef = useRef<number>(0);
  const wsSilenceSentRef = useRef<boolean>(false);

  // Fallback voice refs
  const speechLangRef = useRef<VoiceLang>(speechLang);
  const committedTranscriptRef = useRef<string>('');
  const transcriptRef = useRef<string>('');
  const lastResultTextRef = useRef<string>('');
  const silenceTimeoutRef = useRef<any>(null);
  const recognitionRestartTimeoutRef = useRef<any>(null);
  const speechWatchdogRef = useRef<any>(null);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const askNextoRef = useRef<((query: string) => Promise<void>) | null>(null);
  const submitRecorderTurnRef = useRef<(() => Promise<void>) | null>(null);
  const isRecorderModeRef = useRef<boolean>(false);
  const recordedPcmChunksRef = useRef<Int16Array[]>([]);
  const voiceHistoryRef = useRef<Message[]>([]);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    speechLangRef.current = speechLang;
    if (recognitionRef.current && isFallbackRef.current) {
      recognitionRef.current.lang = speechLang;
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore abort error
      }
    }
  }, [speechLang]);

  useEffect(() => {
    voiceNameRef.current = voiceName;
  }, [voiceName]);

  useEffect(() => {
    emotesRef.current = emotes;
  }, [emotes]);

  useEffect(() => {
    appVolumeRef.current = appVolume;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = appVolume / 100;
    }
  }, [appVolume]);

  useEffect(() => {
    manualTurnActiveRef.current = manualTurnActive;
  }, [manualTurnActive]);

  const float32ToInt16 = (float32: Float32Array) => {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16;
  };

  const int16ToFloat32 = (int16: Int16Array) => {
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      const s = int16[i];
      float32[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
    }
    return float32;
  };

  const downsampleFloat32 = (inputData: Float32Array, sourceRate: number, targetRate = 16000) => {
    if (sourceRate === targetRate) return inputData;
    const ratio = sourceRate / targetRate;
    const newLength = Math.max(1, Math.round(inputData.length / ratio));
    const result = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const originalIndex = i * ratio;
      const index1 = Math.floor(originalIndex);
      const index2 = Math.min(inputData.length - 1, Math.ceil(originalIndex));
      const fraction = originalIndex - index1;
      const val1 = inputData[index1] || 0;
      const val2 = inputData[index2] || 0;
      result[i] = val1 + (val2 - val1) * fraction;
    }
    return result;
  };

  const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  };

  const base64ToArrayBuffer = (base64: string) => {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  };

  const ensureOutputNodes = useCallback((audioContext: AudioContext) => {
    if (!gainNodeRef.current) {
      gainNodeRef.current = audioContext.createGain();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.6;
      outputAnalyserRef.current = analyser;
      gainNodeRef.current.connect(analyser);
      analyser.connect(audioContext.destination);
    }
    gainNodeRef.current.gain.value = appVolumeRef.current / 100;
    return gainNodeRef.current;
  }, []);

  const playAudioChunk = useCallback(
    (audioData: Float32Array) => {
      if (!audioContextRef.current) return;

      const audioContext = audioContextRef.current;
      const buffer = audioContext.createBuffer(1, audioData.length, 24000);
      buffer.getChannelData(0).set(audioData);

      const source = audioContext.createBufferSource();
      source.buffer = buffer;

      const gainNode = ensureOutputNodes(audioContext);
      source.connect(gainNode);

      const currentTime = audioContext.currentTime;
      if (nextStartTimeRef.current < currentTime) {
        nextStartTimeRef.current = currentTime;
      }

      source.start(nextStartTimeRef.current);
      nextStartTimeRef.current += buffer.duration;
      sourceNodeRef.current = source;
    },
    [ensureOutputNodes],
  );

  const stopRecorderCapture = useCallback(() => {
    if (recorderProcessorRef.current) {
      try {
        recorderProcessorRef.current.disconnect();
      } catch {
        // ignore
      }
      recorderProcessorRef.current = null;
    }
    if (recorderSourceRef.current) {
      try {
        recorderSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      recorderSourceRef.current = null;
    }
    recordedPcmChunksRef.current = [];
  }, []);

  const stopSession = useCallback(() => {
    sessionGenerationRef.current += 1;

    if (silenceTimeoutRef.current) {
      clearTimeout(silenceTimeoutRef.current);
      silenceTimeoutRef.current = null;
    }
    if (recognitionRestartTimeoutRef.current) {
      clearTimeout(recognitionRestartTimeoutRef.current);
      recognitionRestartTimeoutRef.current = null;
    }
    if (speechWatchdogRef.current) {
      clearTimeout(speechWatchdogRef.current);
      speechWatchdogRef.current = null;
    }
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (monitorRafRef.current) {
      cancelAnimationFrame(monitorRafRef.current);
      monitorRafRef.current = 0;
    }
    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.abort();
      } catch {
        // ignore
      }
    }
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    activeUtteranceRef.current = null;
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
      } catch {
        // ignore
      }
      sourceNodeRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    stopRecorderCapture();
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {
        // ignore
      }
      audioContextRef.current = null;
    }
    gainNodeRef.current = null;
    outputAnalyserRef.current = null;
    nextStartTimeRef.current = 0;
    isFallbackRef.current = false;
    isRecorderModeRef.current = false;
    isSpeakingRef.current = false;
    isThinkingRef.current = false;
    manualTurnActiveRef.current = false;
    hasSpokenInTurnRef.current = false;
    lastSpeechAtRef.current = 0;
    wsSilenceSentRef.current = false;
    askNextoRef.current = null;
    submitRecorderTurnRef.current = null;
    committedTranscriptRef.current = '';
    transcriptRef.current = '';
    lastResultTextRef.current = '';
    voiceHistoryRef.current = [];
    setManualTurnActive(false);
    setIsLangMenuOpen(false);
    setIsEmoteMenuOpen(false);
    setLiveTranscript('');
    setNextoReply('');
    setIsThinking(false);
    setIsListening(false);
    setIsConnecting(false);
    setIsSpeaking(false);
    setListeningVolume(0);
    setSpeakingVolume(0);
    onVolumeChange?.(0);
  }, [onVolumeChange, stopRecorderCapture]);

  // Responsive Voice Mode for Vercel / Browsers without persistent WebSocket
  const startVoiceFallback = useCallback(
    (audioContext: AudioContext, initialStream: MediaStream) => {
      if (monitorRafRef.current) {
        cancelAnimationFrame(monitorRafRef.current);
        monitorRafRef.current = 0;
      }

      isFallbackRef.current = true;
      setIsConnecting(false);
      setIsListening(true);
      setError(null);

      if (emotesRef.current.length > 0) {
        setActiveEmote(emotesRef.current[0]);
        setEmoteTriggerId((n) => n + 1);
      }

      const resumeListening = () => {
        if (!isOpenRef.current || !isFallbackRef.current) return;
        isSpeakingRef.current = false;
        isThinkingRef.current = false;
        hasSpokenInTurnRef.current = false;
        recordedPcmChunksRef.current = [];
        setIsSpeaking(false);
        setIsThinking(false);
        setSpeakingVolume(0);
        setIsListening(true);
        committedTranscriptRef.current = '';
        transcriptRef.current = '';
        lastResultTextRef.current = '';
        setLiveTranscript('');

        if (!isRecorderModeRef.current && recognitionRef.current) {
          if (recognitionRestartTimeoutRef.current) {
            clearTimeout(recognitionRestartTimeoutRef.current);
          }
          recognitionRestartTimeoutRef.current = setTimeout(() => {
            if (!isOpenRef.current || !isFallbackRef.current || isRecorderModeRef.current) return;
            try {
              recognitionRef.current?.start();
            } catch {
              // ignore if already running
            }
          }, 120);
        }
      };

      const speakWithBrowserSynthesis = (text: string) => {
        if (!window.speechSynthesis) {
          speechWatchdogRef.current = setTimeout(() => {
            resumeListening();
          }, Math.min(8000, Math.max(2200, text.length * 55)));
          return;
        }

        const startUtterance = () => {
          if (!isOpenRef.current || !isFallbackRef.current) return;

          const finishSpeech = () => {
            clearInterval(speechTimer);
            if (speechWatchdogRef.current) {
              clearTimeout(speechWatchdogRef.current);
              speechWatchdogRef.current = null;
            }
            activeUtteranceRef.current = null;
            resumeListening();
          };

          let animTick = 0;
          const speechTimer = setInterval(() => {
            if (!isSpeakingRef.current) {
              clearInterval(speechTimer);
              return;
            }
            animTick++;
            const vol = 28 + Math.sin(animTick * 0.45) * 24 + Math.random() * 18;
            setSpeakingVolume(Math.round(vol));
          }, 110);

          const utterance = new SpeechSynthesisUtterance(text);
          const voices = window.speechSynthesis.getVoices() || [];
          const targetLang = speechLangRef.current;
          const langPrefix = targetLang === 'bn-BD' ? 'bn' : 'en';
          const matchedVoice =
            voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
          if (matchedVoice) {
            utterance.voice = matchedVoice;
          }
          utterance.lang = targetLang;
          utterance.rate = 1.0;
          utterance.pitch = 1.02;
          utterance.volume = appVolumeRef.current / 100;
          activeUtteranceRef.current = utterance;

          utterance.onend = finishSpeech;
          utterance.onerror = finishSpeech;

          const maxEstimatedMs = Math.min(25000, Math.max(4500, text.length * 115));
          speechWatchdogRef.current = setTimeout(() => {
            if (isSpeakingRef.current) {
              try {
                window.speechSynthesis.cancel();
              } catch {
                // ignore
              }
              finishSpeech();
            }
          }, maxEstimatedMs);

          window.speechSynthesis.speak(utterance);
        };

        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
          setTimeout(startUtterance, 65);
        } else {
          startUtterance();
        }
      };

      const speakText = async (text: string) => {
        if (speechWatchdogRef.current) {
          clearTimeout(speechWatchdogRef.current);
          speechWatchdogRef.current = null;
        }
        if (ttsAbortRef.current) {
          ttsAbortRef.current.abort();
        }

        isSpeakingRef.current = true;
        setIsSpeaking(true);
        setIsListening(false);
        setSpeakingVolume(42);

        const controller = new AbortController();
        ttsAbortRef.current = controller;

        // Primary TTS: Gemini 3.8 Flash Lite TTS WAV (natural Bangla & English on every browser/WebView)
        try {
          const ttsRes = await fetch('/api/voice/tts', {
            method: 'POST',
            headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
            credentials: 'include',
            signal: controller.signal,
            body: JSON.stringify({
              text,
              voiceName: voiceNameRef.current,
              language: speechLangRef.current,
            }),
          });

          if (!ttsRes.ok) {
            throw new Error(`TTS HTTP ${ttsRes.status}`);
          }

          const ttsData = (await ttsRes.json()) as { audioBase64?: string };
          if (!ttsData.audioBase64 || !isOpenRef.current || !isFallbackRef.current) {
            throw new Error('Missing audio payload');
          }

          const ctx = audioContextRef.current;
          if (!ctx) throw new Error('AudioContext closed');
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => {});
          }

          const wavBuffer = base64ToArrayBuffer(ttsData.audioBase64);
          const decodedBuffer = await ctx.decodeAudioData(wavBuffer);

          if (!isOpenRef.current || !isFallbackRef.current) return;

          const source = ctx.createBufferSource();
          source.buffer = decodedBuffer;
          const gainNode = ensureOutputNodes(ctx);
          source.connect(gainNode);
          sourceNodeRef.current = source;

          const sampleBuffer = new Uint8Array(128);
          let finished = false;
          const cleanupAndResume = () => {
            if (finished) return;
            finished = true;
            if (speechWatchdogRef.current) {
              clearTimeout(speechWatchdogRef.current);
              speechWatchdogRef.current = null;
            }
            sourceNodeRef.current = null;
            resumeListening();
          };

          const meterOutput = () => {
            if (finished || !isSpeakingRef.current || !isOpenRef.current) return;
            if (outputAnalyserRef.current) {
              outputAnalyserRef.current.getByteTimeDomainData(sampleBuffer);
              let sumSq = 0;
              for (let i = 0; i < sampleBuffer.length; i++) {
                const norm = (sampleBuffer[i] - 128) / 128;
                sumSq += norm * norm;
              }
              const rms = Math.sqrt(sumSq / sampleBuffer.length);
              const outVol = Math.min(100, rms * 380);
              setSpeakingVolume(Math.max(18, Math.round(outVol)));
            }
            requestAnimationFrame(meterOutput);
          };

          source.onended = cleanupAndResume;
          speechWatchdogRef.current = setTimeout(
            cleanupAndResume,
            Math.ceil(decodedBuffer.duration * 1000) + 1200,
          );

          source.start(0);
          requestAnimationFrame(meterOutput);
          return;
        } catch (err) {
          if (controller.signal.aborted || !isOpenRef.current || !isFallbackRef.current) {
            return;
          }
          console.warn('Server TTS fallback to browser speechSynthesis:', err);
        }

        speakWithBrowserSynthesis(text);
      };

      const askNexto = async (userTranscript: string) => {
        const text = userTranscript.trim();
        if (!text || isSpeakingRef.current || isThinkingRef.current) return;

        if (silenceTimeoutRef.current) {
          clearTimeout(silenceTimeoutRef.current);
          silenceTimeoutRef.current = null;
        }
        if (recognitionRestartTimeoutRef.current) {
          clearTimeout(recognitionRestartTimeoutRef.current);
          recognitionRestartTimeoutRef.current = null;
        }

        manualTurnActiveRef.current = false;
        setManualTurnActive(false);

        if (!isRecorderModeRef.current && recognitionRef.current) {
          try {
            recognitionRef.current.stop();
          } catch {
            // ignore
          }
        }

        isThinkingRef.current = true;
        setIsListening(false);
        setIsThinking(true);
        setIsSpeaking(false);
        setSpeakingVolume(16);
        setNextoReply('');
        setError(null);

        if (emotesRef.current.length > 0) {
          setActiveEmote(emotesRef.current[0]);
          setEmoteTriggerId((n) => n + 1);
        }

        try {
          const historySnapshot = voiceHistoryRef.current.slice(-10);
          const res = await fetch('/api/chat/stream', {
            method: 'POST',
            headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
            credentials: 'include',
            body: JSON.stringify({
              message: text,
              history: historySnapshot,
              voiceMode: true,
              language: speechLangRef.current,
            }),
          });

          if (!res.ok || !res.body) {
            throw new Error(`Server returned status ${res.status}`);
          }

          isThinkingRef.current = false;
          setIsThinking(false);

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let fullReply = '';
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const jsonStr = trimmed.slice(5).trim();
              if (!jsonStr) continue;
              let evt: { text?: string; error?: string };
              try {
                evt = JSON.parse(jsonStr) as { text?: string; error?: string };
              } catch {
                continue;
              }
              if (evt.error) {
                throw new Error(evt.error);
              }
              if (evt.text) {
                fullReply += evt.text;
                setNextoReply(fullReply);
              }
            }
          }

          const cleanReply = fullReply.replace(/[*#`_]/g, '').trim();
          if (cleanReply) {
            voiceHistoryRef.current = [
              ...voiceHistoryRef.current.slice(-8),
              { role: 'user', content: text },
              { role: 'model', content: cleanReply },
            ];
            await speakText(cleanReply);
          } else {
            resumeListening();
          }
        } catch (err) {
          console.error('Nexto voice query error:', err);
          setError(err instanceof Error ? err.message : 'Could not get response from Nexto.');
          resumeListening();
        }
      };

      askNextoRef.current = askNexto;

      // Universal Audio-Capture WAV VAD mode (used when Web Speech API is missing or blocked in WebView)
      const activateRecorderVadMode = async () => {
        if (!isOpenRef.current || !isFallbackRef.current || isRecorderModeRef.current) return;
        isRecorderModeRef.current = true;

        if (recognitionRef.current) {
          const oldRec = recognitionRef.current;
          recognitionRef.current = null;
          try {
            oldRec.onresult = null;
            oldRec.onerror = null;
            oldRec.onend = null;
            oldRec.abort();
          } catch {
            // ignore
          }
        }

        let stream = mediaStreamRef.current;
        const hasLiveTrack = stream?.getAudioTracks().some((t) => t.readyState === 'live');
        if (!hasLiveTrack) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });
            mediaStreamRef.current = stream;
          } catch (err) {
            setError(
              err instanceof Error
                ? err.message
                : 'Microphone permission is required for voice chat.',
            );
            return;
          }
        }

        const ctx = audioContextRef.current;
        if (!ctx || !stream) return;

        const submitRecordedAudio = async () => {
          if (isSpeakingRef.current || isThinkingRef.current) return;
          const chunks = recordedPcmChunksRef.current;
          recordedPcmChunksRef.current = [];
          hasSpokenInTurnRef.current = false;

          if (chunks.length < 3) {
            setError('No speech detected yet — speak and tap again, or talk naturally.');
            return;
          }

          isThinkingRef.current = true;
          setIsListening(false);
          setIsThinking(true);
          setError(null);

          try {
            const wavBase64 = encodePcm16WavBase64(chunks, 16000);
            const trRes = await fetch('/api/voice/transcribe', {
              method: 'POST',
              headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
              credentials: 'include',
              body: JSON.stringify({
                audioBase64: wavBase64,
                mimeType: 'audio/wav',
                language: speechLangRef.current,
              }),
            });
            const trData = (await trRes.json().catch(() => ({}))) as {
              text?: string;
              error?: string;
            };
            if (!trRes.ok) {
              throw new Error(trData.error || 'Could not transcribe audio.');
            }
            const spokenText = (trData.text || '').trim();
            if (!spokenText) {
              resumeListening();
              return;
            }
            transcriptRef.current = spokenText;
            setLiveTranscript(spokenText);
            isThinkingRef.current = false;
            await askNexto(spokenText);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to process voice input.');
            resumeListening();
          }
        };

        submitRecorderTurnRef.current = submitRecordedAudio;

        const recSource = ctx.createMediaStreamSource(stream);
        const recProcessor = ctx.createScriptProcessor(4096, 1, 1);
        recorderSourceRef.current = recSource;
        recorderProcessorRef.current = recProcessor;

        recProcessor.onaudioprocess = (e) => {
          if (!isOpenRef.current || !isFallbackRef.current || !isRecorderModeRef.current) return;
          if (isSpeakingRef.current || isThinkingRef.current) return;

          const inputData = e.inputBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < inputData.length; i++) {
            sum += inputData[i] * inputData[i];
          }
          const rms = Math.sqrt(sum / inputData.length);
          const vol = Math.min(100, Math.round(rms * 500));
          setListeningVolume(vol);
          onVolumeChange?.(vol);

          const now = Date.now();
          if (rms >= SPEECH_RMS_THRESHOLD) {
            hasSpokenInTurnRef.current = true;
            lastSpeechAtRef.current = now;
          }

          if (hasSpokenInTurnRef.current || manualTurnActiveRef.current) {
            const downsampled = downsampleFloat32(inputData, ctx.sampleRate, 16000);
            recordedPcmChunksRef.current.push(float32ToInt16(downsampled));
            // Keep max ~45 seconds in memory
            if (recordedPcmChunksRef.current.length > 260) {
              recordedPcmChunksRef.current.shift();
            }
          }

          if (
            !manualTurnActiveRef.current &&
            hasSpokenInTurnRef.current &&
            now - lastSpeechAtRef.current >= AUTO_SILENCE_MS
          ) {
            void submitRecordedAudio();
          }
        };

        recSource.connect(recProcessor);
        recProcessor.connect(ctx.destination);
      };

      const SpeechRecognitionClass =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (!SpeechRecognitionClass) {
        void activateRecorderVadMode();
        return;
      }

      // Release initial getUserMedia tracks before starting Web Speech API so Android Chrome/WebView
      // does not throw `audio-capture` hardware mic contention.
      initialStream.getTracks().forEach((track) => track.stop());
      if (mediaStreamRef.current === initialStream) {
        mediaStreamRef.current = null;
      }

      const recognition = new SpeechRecognitionClass();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = speechLangRef.current;
      recognitionRef.current = recognition;

      recognition.onspeechstart = () => {
        if (!isSpeakingRef.current && !isThinkingRef.current) {
          setListeningVolume(55);
          onVolumeChange?.(55);
        }
      };

      recognition.onspeechend = () => {
        setListeningVolume(0);
        onVolumeChange?.(0);
      };

      recognition.onresult = (event: any) => {
        if (isSpeakingRef.current || isThinkingRef.current) return;

        let sessionFinal = '';
        let sessionInterim = '';
        let hasNewFinal = false;

        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            sessionFinal += piece + ' ';
            hasNewFinal = true;
          } else {
            sessionInterim += piece;
          }
        }

        const combined = `${committedTranscriptRef.current} ${sessionFinal} ${sessionInterim}`
          .replace(/\s+/g, ' ')
          .trim();

        if (!combined) return;

        const textChanged = combined !== lastResultTextRef.current;
        lastResultTextRef.current = combined;
        transcriptRef.current = combined;
        setLiveTranscript(combined);
        setListeningVolume(62);
        onVolumeChange?.(62);

        // In manual continuous turn mode, wait for the user's 2nd button click
        if (manualTurnActiveRef.current) {
          if (silenceTimeoutRef.current) {
            clearTimeout(silenceTimeoutRef.current);
            silenceTimeoutRef.current = null;
          }
          return;
        }

        if (textChanged || hasNewFinal) {
          if (silenceTimeoutRef.current) {
            clearTimeout(silenceTimeoutRef.current);
          }
          silenceTimeoutRef.current = setTimeout(() => {
            if (
              !manualTurnActiveRef.current &&
              transcriptRef.current.trim() &&
              !isSpeakingRef.current &&
              !isThinkingRef.current
            ) {
              void askNexto(transcriptRef.current);
            }
          }, hasNewFinal ? 800 : FALLBACK_SILENCE_MS);
        }
      };

      recognition.onerror = (e: any) => {
        const errCode = String(e?.error || '');
        if (errCode === 'no-speech' || errCode === 'aborted') return;

        console.warn('Speech recognition error:', errCode);

        if (
          errCode === 'service-not-allowed' ||
          errCode === 'network' ||
          errCode === 'audio-capture' ||
          errCode === 'language-not-supported'
        ) {
          // Automatically fall back to direct microphone WAV recording + Gemini Transcribe
          void activateRecorderVadMode();
          return;
        }

        if (errCode === 'not-allowed') {
          setError('Microphone access was denied. Please allow microphone permission in your browser.');
        }
      };

      recognition.onend = () => {
        if (!isOpenRef.current || !isFallbackRef.current || isRecorderModeRef.current) return;
        if (isSpeakingRef.current || isThinkingRef.current) return;

        if (transcriptRef.current.trim()) {
          committedTranscriptRef.current = transcriptRef.current.trim();
        }
        lastResultTextRef.current = committedTranscriptRef.current;

        if (!manualTurnActiveRef.current && transcriptRef.current.trim() && !silenceTimeoutRef.current) {
          silenceTimeoutRef.current = setTimeout(() => {
            if (
              !manualTurnActiveRef.current &&
              transcriptRef.current.trim() &&
              !isSpeakingRef.current &&
              !isThinkingRef.current
            ) {
              void askNexto(transcriptRef.current);
            }
          }, 450);
        }

        if (recognitionRestartTimeoutRef.current) {
          clearTimeout(recognitionRestartTimeoutRef.current);
        }
        recognitionRestartTimeoutRef.current = setTimeout(() => {
          if (
            !isOpenRef.current ||
            !isFallbackRef.current ||
            isRecorderModeRef.current ||
            isSpeakingRef.current ||
            isThinkingRef.current
          ) {
            return;
          }
          try {
            recognition.lang = speechLangRef.current;
            recognition.start();
          } catch {
            // ignore restart collision
          }
        }, 150);
      };

      try {
        recognition.start();
      } catch (err) {
        console.warn('Recognition start error, switching to audio recorder mode:', err);
        void activateRecorderVadMode();
      }
    },
    [ensureOutputNodes, onVolumeChange],
  );

  const startSession = useCallback(async () => {
    const myGen = sessionGenerationRef.current + 1;
    sessionGenerationRef.current = myGen;

    try {
      setIsConnecting(true);
      setError(null);

      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContextClass) {
        throw new Error('Web Audio is not supported in this browser.');
      }

      let audioContext: AudioContext;
      try {
        audioContext = new AudioContextClass();
      } catch {
        audioContext = new AudioContextClass({ sampleRate: 44100 });
      }
      if (sessionGenerationRef.current !== myGen) {
        audioContext.close().catch(() => {});
        return;
      }
      audioContextRef.current = audioContext;
      nextStartTimeRef.current = audioContext.currentTime;

      if (audioContext.state === 'suspended') {
        try {
          await audioContext.resume();
        } catch (e) {
          console.warn('AudioContext resume warning:', e);
        }
      }

      if (!navigator?.mediaDevices?.getUserMedia) {
        throw new Error(
          'Microphone access is not supported in this browser or requires an HTTPS connection.',
        );
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err: any) {
          if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
            throw new Error(
              'Microphone permission was denied. Please allow microphone access and try again.',
            );
          }
          if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
            throw new Error('No microphone was found on your device.');
          }
          throw new Error(err?.message || 'Could not access your microphone.');
        }
      }

      if (sessionGenerationRef.current !== myGen) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mediaStreamRef.current = stream;

      const isVercel =
        typeof window !== 'undefined' &&
        (window.location.hostname.endsWith('.vercel.app') ||
          window.location.hostname.includes('vercel'));

      if (isVercel) {
        startVoiceFallback(audioContext, stream);
        return;
      }

      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      const sampleBuffer = new Uint8Array(128);
      const monitorOutput = () => {
        const ctx = audioContextRef.current;
        if (!ctx || isFallbackRef.current || sessionGenerationRef.current !== myGen) return;

        const hasScheduledAudio = nextStartTimeRef.current > ctx.currentTime + 0.04;
        let outVol = 0;
        if (outputAnalyserRef.current && hasScheduledAudio) {
          outputAnalyserRef.current.getByteTimeDomainData(sampleBuffer);
          let sumSq = 0;
          for (let i = 0; i < sampleBuffer.length; i++) {
            const norm = (sampleBuffer[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / sampleBuffer.length);
          outVol = Math.min(100, rms * 380);
        }

        isSpeakingRef.current = hasScheduledAudio;
        setIsSpeaking(hasScheduledAudio);
        setSpeakingVolume(hasScheduledAudio ? Math.max(18, Math.round(outVol)) : 0);

        monitorRafRef.current = requestAnimationFrame(monitorOutput);
      };
      monitorRafRef.current = requestAnimationFrame(monitorOutput);

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sealToken = getClientSeal();
      const wsUrl = `${wsProtocol}//${window.location.host}/api/live?voiceName=${encodeURIComponent(
        voiceNameRef.current,
      )}&lang=${encodeURIComponent(speechLangRef.current)}${
        sealToken ? `&seal=${encodeURIComponent(sealToken)}` : ''
      }`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
        wsRef.current = ws;
      } catch {
        startVoiceFallback(audioContext, stream);
        return;
      }

      let streamingStarted = false;

      const fallbackTimer = setTimeout(() => {
        if (!streamingStarted && wsRef.current === ws && sessionGenerationRef.current === myGen) {
          console.log('WebSocket connection timed out, activating fallback mode.');
          wsRef.current = null;
          try {
            ws.close();
          } catch {
            // ignore
          }
          startVoiceFallback(audioContext, stream);
        }
      }, 2200);

      const startAudioStreaming = () => {
        clearTimeout(fallbackTimer);
        setIsConnecting(false);
        setIsListening(true);
        if (emotesRef.current.length > 0) {
          setActiveEmote(emotesRef.current[0]);
          setEmoteTriggerId((n) => n + 1);
        }

        processor.onaudioprocess = (e) => {
          if (ws.readyState !== WebSocket.OPEN) return;

          const inputData = e.inputBuffer.getChannelData(0);

          let sum = 0;
          for (let i = 0; i < inputData.length; i++) {
            sum += inputData[i] * inputData[i];
          }
          const rms = Math.sqrt(sum / inputData.length);
          const calculatedVolume = Math.min(100, Math.round(rms * 500));
          setListeningVolume(calculatedVolume);
          onVolumeChange?.(calculatedVolume);

          if (isSpeakingRef.current && rms < BARGE_IN_RMS_THRESHOLD) {
            return;
          }

          const now = Date.now();
          if (rms >= SPEECH_RMS_THRESHOLD) {
            hasSpokenInTurnRef.current = true;
            lastSpeechAtRef.current = now;
            wsSilenceSentRef.current = false;
            if (isThinkingRef.current) {
              isThinkingRef.current = false;
              setIsThinking(false);
            }
          } else if (
            !manualTurnActiveRef.current &&
            hasSpokenInTurnRef.current &&
            !wsSilenceSentRef.current &&
            !isSpeakingRef.current &&
            now - lastSpeechAtRef.current >= AUTO_SILENCE_MS
          ) {
            wsSilenceSentRef.current = true;
            hasSpokenInTurnRef.current = false;
            isThinkingRef.current = true;
            setIsThinking(true);
            try {
              ws.send(JSON.stringify({ type: 'audio_stream_end' }));
            } catch {
              // ignore send error
            }
            return;
          }

          if (!hasSpokenInTurnRef.current && !manualTurnActiveRef.current && rms < SPEECH_RMS_THRESHOLD) {
            return;
          }

          const finalData = downsampleFloat32(inputData, audioContext.sampleRate, 16000);
          const int16Data = float32ToInt16(finalData);
          const base64Audio = arrayBufferToBase64(int16Data.buffer);

          ws.send(JSON.stringify({ audio: base64Audio }));
        };

        source.connect(processor);
        processor.connect(audioContext.destination);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            data?: string;
            text?: string;
            message?: string;
          };

          if (msg.type === 'ready' && !streamingStarted) {
            streamingStarted = true;
            startAudioStreaming();
          } else if (msg.type === 'input_transcript' && msg.text) {
            setLiveTranscript((prev) => `${prev} ${msg.text}`.trim());
          } else if (msg.type === 'output_transcript' && msg.text) {
            setNextoReply((prev) => `${prev}${msg.text}`);
          } else if (msg.type === 'audio' && msg.data) {
            if (!streamingStarted) {
              streamingStarted = true;
              startAudioStreaming();
            }
            if (isThinkingRef.current) {
              isThinkingRef.current = false;
              setIsThinking(false);
            }
            const audioData = base64ToArrayBuffer(msg.data);
            const int16Data = new Int16Array(audioData);
            const float32Data = int16ToFloat32(int16Data);
            playAudioChunk(float32Data);
          } else if (msg.type === 'interrupted') {
            if (sourceNodeRef.current) {
              try {
                sourceNodeRef.current.stop();
              } catch {
                // ignore
              }
            }
            nextStartTimeRef.current = audioContextRef.current?.currentTime || 0;
            isSpeakingRef.current = false;
            setIsSpeaking(false);
            setSpeakingVolume(0);
          } else if (msg.type === 'turn_complete') {
            isThinkingRef.current = false;
            setIsThinking(false);
            hasSpokenInTurnRef.current = false;
            wsSilenceSentRef.current = false;
            setLiveTranscript('');
          } else if (msg.type === 'error') {
            clearTimeout(fallbackTimer);
            if (!streamingStarted) {
              wsRef.current = null;
              try {
                ws.close();
              } catch {
                // ignore
              }
              startVoiceFallback(audioContext, stream);
            } else {
              setError(msg.message || 'Voice connection error occurred.');
              setIsConnecting(false);
              isThinkingRef.current = false;
              setIsThinking(false);
            }
          }
        } catch (err) {
          console.error('Failed to parse live message:', err);
        }
      };

      ws.onerror = () => {
        clearTimeout(fallbackTimer);
        if (!streamingStarted && sessionGenerationRef.current === myGen) {
          wsRef.current = null;
          startVoiceFallback(audioContext, stream);
        } else {
          setError('Voice connection error occurred.');
          setIsConnecting(false);
        }
      };

      ws.onclose = () => {
        clearTimeout(fallbackTimer);
        if (!streamingStarted && sessionGenerationRef.current === myGen) {
          wsRef.current = null;
          startVoiceFallback(audioContext, stream);
        } else {
          setIsListening(false);
          setIsSpeaking(false);
          setIsConnecting(false);
        }
      };
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Failed to start voice session.');
      setIsConnecting(false);
      stopSession();
    }
  }, [playAudioChunk, onVolumeChange, stopSession, startVoiceFallback]);

  useEffect(() => {
    if (isOpen) {
      void startSession();
    } else {
      stopSession();
    }
    return () => {
      stopSession();
    };
  }, [isOpen, startSession, stopSession]);

  if (!isOpen) return null;

  const handleSelectLanguage = (nextLang: VoiceLang) => {
    setIsLangMenuOpen(false);
    if (nextLang === speechLang) return;
    speechLangRef.current = nextLang;
    setSpeechLang(nextLang);
    setLiveTranscript('');
    setNextoReply('');
    setError(null);

    // If connected over Live WebSocket, reconnect cleanly with the new language instruction
    if (!isFallbackRef.current && wsRef.current) {
      stopSession();
      void startSession();
    }
  };

  const submitCurrentSpeech = () => {
    if (silenceTimeoutRef.current) {
      clearTimeout(silenceTimeoutRef.current);
      silenceTimeoutRef.current = null;
    }

    if (isFallbackRef.current) {
      if (isRecorderModeRef.current && submitRecorderTurnRef.current) {
        void submitRecorderTurnRef.current();
        return;
      }
      const text = transcriptRef.current.trim() || liveTranscript.trim();
      if (text && askNextoRef.current && !isSpeakingRef.current && !isThinkingRef.current) {
        void askNextoRef.current(text);
      } else {
        setError('No speech detected yet — speak and tap again, or talk naturally.');
      }
      return;
    }

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsSilenceSentRef.current = true;
      hasSpokenInTurnRef.current = false;
      isThinkingRef.current = true;
      setIsThinking(true);
      setNextoReply('');
      wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
    }
  };

  // Optional 2-click continuous turn toggle
  const handleManualTurnToggle = () => {
    if (isConnecting || isSpeaking || isThinking) return;

    if (!manualTurnActive) {
      if (silenceTimeoutRef.current) {
        clearTimeout(silenceTimeoutRef.current);
        silenceTimeoutRef.current = null;
      }
      setError(null);
      setNextoReply('');
      wsSilenceSentRef.current = false;
      manualTurnActiveRef.current = true;
      setManualTurnActive(true);
    } else {
      manualTurnActiveRef.current = false;
      setManualTurnActive(false);
      submitCurrentSpeech();
    }
  };

  const robotState: RobotState = isConnecting
    ? 'connecting'
    : isThinking
      ? 'thinking'
      : isSpeaking
        ? 'speaking'
        : isListening
          ? 'listening'
          : 'idle';

  const activeAudioLevel = isSpeaking ? speakingVolume : listeningVolume;

  const statusTitle = isConnecting
    ? 'Connecting...'
    : isThinking
      ? 'Nexto is Thinking...'
      : isSpeaking
        ? 'Nexto is Speaking...'
        : manualTurnActive
          ? 'Speak Freely...'
          : isListening
            ? liveTranscript.trim()
              ? 'Hearing You Speak...'
              : 'Listening Closely...'
            : 'Ready';

  const statusSubtitle = isConnecting
    ? 'Waking up Nexto for live voice conversation...'
    : isThinking
      ? 'Preparing Nexto’s response...'
      : isSpeaking
        ? 'Nexto is answering you now.'
        : manualTurnActive
          ? 'Keep talking without cutoff — tap again when you finish.'
          : isListening
            ? liveTranscript.trim()
              ? 'Pause briefly to hear Nexto reply automatically.'
              : 'Speak naturally like a call, or use the optional talk button below.'
            : 'Tap End Call when finished.';

  return (
    <div className="fixed inset-0 bg-slate-950/60 flex items-center justify-center z-[90] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden relative border border-slate-200">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-20 p-2 rounded-full bg-white/90 text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors shadow-sm cursor-pointer"
          aria-label="Close voice assistant"
        >
          <X size={20} />
        </button>

        {/* 3D Robot Stage */}
        <div className="relative h-64 sm:h-72 w-full bg-gradient-to-b from-sky-50 via-blue-50/70 to-white border-b border-slate-100 flex items-center justify-center">
          <div className="absolute top-4 left-4 z-10 px-3 py-1 rounded-full bg-white/95 border border-slate-200 shadow-sm text-xs font-semibold text-slate-700">
            {isConnecting
              ? 'Connecting'
              : isThinking
                ? 'Thinking'
                : isSpeaking
                  ? 'Speaking'
                  : manualTurnActive
                    ? 'Recording Turn'
                    : isListening
                      ? 'Call Active'
                      : 'Standby'}
          </div>

          <ErrorBoundary fallback={<NextoLogo className="w-16 h-16" brightness={brightness} />}>
            <NextoRobot3D
              state={robotState}
              audioLevel={activeAudioLevel}
              brightness={brightness}
              activeEmote={activeEmote}
              emoteTriggerId={emoteTriggerId}
              onEmoteComplete={() => setActiveEmote(null)}
              enableOrbit={true}
              cameraDistance={4.35}
              cameraY={1.58}
              targetY={1.34}
            />
          </ErrorBoundary>
        </div>

        {/* Status & Controls */}
        <div className="p-5 space-y-3.5 max-h-[56vh] overflow-y-auto">
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold text-slate-900">{statusTitle}</h3>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">{statusSubtitle}</p>
          </div>

          {/* Clean Compact Single-Button Controls: Language + Emotes */}
          <div className="flex items-center justify-center gap-2 relative">
            {/* Single Language Selector Button */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setIsLangMenuOpen((v) => !v);
                  setIsEmoteMenuOpen(false);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Globe size={14} className="text-blue-600" />
                <span>{speechLang === 'bn-BD' ? 'Bangla' : 'English'}</span>
                <ChevronDown size={13} className="text-slate-400" />
              </button>

              {isLangMenuOpen && (
                <div className="absolute left-0 top-full mt-1.5 w-40 bg-white border border-slate-200 rounded-xl shadow-lg p-1 z-30">
                  <button
                    type="button"
                    onClick={() => handleSelectLanguage('en-US')}
                    className={`w-full px-3 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${
                      speechLang === 'en-US'
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>English</span>
                    {speechLang === 'en-US' && <Check size={13} className="text-blue-600" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectLanguage('bn-BD')}
                    className={`w-full px-3 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${
                      speechLang === 'bn-BD'
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>Bangla</span>
                    {speechLang === 'bn-BD' && <Check size={13} className="text-blue-600" />}
                  </button>
                </div>
              )}
            </div>

            {/* Single Emotes Selector Button */}
            {emotes.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setIsEmoteMenuOpen((v) => !v);
                    setIsLangMenuOpen(false);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Smile size={14} className="text-blue-600" />
                  <span>{activeEmote ? `${activeEmote.icon} ${activeEmote.name}` : 'Emotes'}</span>
                  <ChevronDown size={13} className="text-slate-400" />
                </button>

                {isEmoteMenuOpen && (
                  <div className="absolute right-0 top-full mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-lg p-1.5 z-30 max-h-48 overflow-y-auto space-y-1">
                    {emotes.map((emote) => (
                      <button
                        key={emote.id}
                        type="button"
                        onClick={() => {
                          setActiveEmote(emote);
                          setEmoteTriggerId((n) => n + 1);
                          setIsEmoteMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                          activeEmote?.id === emote.id
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{emote.icon}</span>
                        <span className="truncate">{emote.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Optional 2-Click Continuous Talk / Finish Speaking Button */}
          {!isConnecting && (
            <button
              type="button"
              disabled={isSpeaking || isThinking}
              onClick={handleManualTurnToggle}
              className={`w-full py-3 px-4 rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 ${
                manualTurnActive
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white shadow-md ring-2 ring-emerald-200'
                  : 'bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 shadow-sm'
              }`}
            >
              {manualTurnActive ? (
                <>
                  <Check size={16} className="shrink-0" />
                  <span>Finish Speaking (Tap to Send)</span>
                </>
              ) : (
                <>
                  <Mic size={16} className="shrink-0" />
                  <span>Tap to Talk (Optional)</span>
                </>
              )}
            </button>
          )}

          {/* Real-time Live User Transcript */}
          {liveTranscript && (
            <div className="p-3 bg-blue-50/80 border border-blue-200 rounded-2xl space-y-1 text-left">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-blue-600 uppercase tracking-wider flex items-center gap-1">
                  <Mic size={11} className="text-blue-600 animate-pulse" /> Hearing:
                </span>
                <span className="text-[10px] text-blue-500 font-medium">
                  {manualTurnActive ? 'Continuous mode active' : 'Auto-replies on pause'}
                </span>
              </div>
              <p className="text-xs text-slate-800 font-medium leading-relaxed">
                "{liveTranscript}"
              </p>
            </div>
          )}

          {/* Nexto AI Response Box */}
          {(isThinking || nextoReply) && (
            <div className="p-3.5 bg-slate-900 border border-slate-800 text-white rounded-2xl space-y-1.5 text-left max-h-36 overflow-y-auto shadow-md">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-sky-400 uppercase tracking-wider">
                <NextoLogo className="w-3.5 h-3.5" />
                <span>{isThinking && !nextoReply ? 'Nexto is thinking...' : 'Nexto says:'}</span>
              </div>
              {isThinking && !nextoReply ? (
                <div className="flex items-center gap-2 py-1 text-xs text-slate-400">
                  <Loader2 size={13} className="animate-spin text-sky-400" />
                  <span>Processing answer...</span>
                </div>
              ) : (
                <p className="text-xs text-slate-200 leading-relaxed font-normal whitespace-pre-wrap">
                  {nextoReply}
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="space-y-2">
              <div className="text-red-600 text-xs bg-red-50 border border-red-200 p-3 rounded-xl text-center space-y-1">
                <p className="font-semibold">{error}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopSession();
                  void startSession();
                }}
                className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <RefreshCw size={14} />
                <span>Allow Microphone & Try Again</span>
              </button>
            </div>
          )}

          <div className="flex justify-center pt-2 border-t border-slate-100">
            <button
              onClick={onClose}
              className="px-6 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-full text-sm font-semibold transition-colors flex items-center gap-2 cursor-pointer"
            >
              <PhoneOff size={16} />
              <span>End Call</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VoiceAssistant;
