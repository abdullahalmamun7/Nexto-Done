import React, { useState, useRef, useEffect, useCallback } from 'react';
import { X, PhoneOff, RefreshCw, Mic, Check, Loader2, Globe } from 'lucide-react';
import type { Message, RobotEmote, RobotState } from '../types';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';
import ErrorBoundary from './ErrorBoundary';

interface VoiceAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  onVolumeChange?: (volume: number) => void;
  volume?: number;
  voiceName?: string;
  brightness?: number;
  emotes?: RobotEmote[];
}

const SPEECH_RMS_THRESHOLD = 0.015;
const BARGE_IN_RMS_THRESHOLD = 0.048;
const AUTO_SILENCE_MS = 1100;
const FALLBACK_SILENCE_MS = 1050;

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
  const [speechLang, setSpeechLang] = useState<'bn-BD' | 'en-US'>('bn-BD');

  const [activeEmote, setActiveEmote] = useState<RobotEmote | null>(null);
  const [emoteTriggerId, setEmoteTriggerId] = useState(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<any>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const monitorRafRef = useRef<number>(0);
  const appVolumeRef = useRef<number>(appVolume);
  const emotesRef = useRef<RobotEmote[]>(emotes);
  const isFallbackRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isThinkingRef = useRef<boolean>(false);
  const manualTurnActiveRef = useRef<boolean>(false);
  const isOpenRef = useRef<boolean>(isOpen);

  // Live WS turn-detection refs
  const hasSpokenInTurnRef = useRef<boolean>(false);
  const lastSpeechAtRef = useRef<number>(0);
  const wsSilenceSentRef = useRef<boolean>(false);

  // Web Speech fallback refs
  const speechLangRef = useRef<'bn-BD' | 'en-US'>(speechLang);
  const committedTranscriptRef = useRef<string>('');
  const transcriptRef = useRef<string>('');
  const lastResultTextRef = useRef<string>('');
  const silenceTimeoutRef = useRef<any>(null);
  const speechWatchdogRef = useRef<any>(null);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const askNextoRef = useRef<((query: string) => Promise<void>) | null>(null);
  const voiceHistoryRef = useRef<Message[]>([]);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    speechLangRef.current = speechLang;
    if (recognitionRef.current) {
      recognitionRef.current.lang = speechLang;
    }
  }, [speechLang]);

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

  const playAudioChunk = useCallback((audioData: Float32Array) => {
    if (!audioContextRef.current) return;

    const audioContext = audioContextRef.current;
    const buffer = audioContext.createBuffer(1, audioData.length, 24000);
    buffer.getChannelData(0).set(audioData);

    const source = audioContext.createBufferSource();
    source.buffer = buffer;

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
    source.connect(gainNodeRef.current);

    const currentTime = audioContext.currentTime;
    if (nextStartTimeRef.current < currentTime) {
      nextStartTimeRef.current = currentTime;
    }

    source.start(nextStartTimeRef.current);
    nextStartTimeRef.current += buffer.duration;
    sourceNodeRef.current = source;
  }, []);

  const stopSession = useCallback(() => {
    if (silenceTimeoutRef.current) {
      clearTimeout(silenceTimeoutRef.current);
      silenceTimeoutRef.current = null;
    }
    if (speechWatchdogRef.current) {
      clearTimeout(speechWatchdogRef.current);
      speechWatchdogRef.current = null;
    }
    if (monitorRafRef.current) {
      cancelAnimationFrame(monitorRafRef.current);
      monitorRafRef.current = 0;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    activeUtteranceRef.current = null;
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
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
    sourceNodeRef.current = null;
    nextStartTimeRef.current = 0;
    isFallbackRef.current = false;
    isSpeakingRef.current = false;
    isThinkingRef.current = false;
    manualTurnActiveRef.current = false;
    hasSpokenInTurnRef.current = false;
    lastSpeechAtRef.current = 0;
    wsSilenceSentRef.current = false;
    askNextoRef.current = null;
    committedTranscriptRef.current = '';
    transcriptRef.current = '';
    lastResultTextRef.current = '';
    voiceHistoryRef.current = [];
    setManualTurnActive(false);
    setLiveTranscript('');
    setNextoReply('');
    setIsThinking(false);
    setIsListening(false);
    setIsConnecting(false);
    setIsSpeaking(false);
    setListeningVolume(0);
    setSpeakingVolume(0);
    onVolumeChange?.(0);
  }, [onVolumeChange]);

  // Fast, responsive voice mode for Vercel Serverless and browsers without persistent WebSocket
  const startWebSpeechFallback = useCallback(
    (audioContext: AudioContext, stream: MediaStream) => {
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

      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const updateMicVolume = () => {
        if (!audioContextRef.current || !isFallbackRef.current) return;
        if (isSpeakingRef.current || isThinkingRef.current) {
          monitorRafRef.current = requestAnimationFrame(updateMicVolume);
          return;
        }
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        const volume = Math.min(100, Math.round((avg / 255) * 160));
        setListeningVolume(volume);
        onVolumeChange?.(volume);
        monitorRafRef.current = requestAnimationFrame(updateMicVolume);
      };
      monitorRafRef.current = requestAnimationFrame(updateMicVolume);

      const SpeechRecognitionClass =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (!SpeechRecognitionClass) {
        setError(
          'Speech recognition is not supported on this browser. Please use Google Chrome or Safari for voice mode.',
        );
        return;
      }

      const recognition = new SpeechRecognitionClass();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = speechLangRef.current || 'bn-BD';
      recognitionRef.current = recognition;

      const resumeListening = () => {
        if (!isOpenRef.current || !isFallbackRef.current) return;
        isSpeakingRef.current = false;
        isThinkingRef.current = false;
        setIsSpeaking(false);
        setIsThinking(false);
        setSpeakingVolume(0);
        setIsListening(true);
        committedTranscriptRef.current = '';
        transcriptRef.current = '';
        lastResultTextRef.current = '';
        setLiveTranscript('');
        try {
          recognition.start();
        } catch {
          // ignore if already started
        }
      };

      const speakText = (text: string) => {
        if (speechWatchdogRef.current) {
          clearTimeout(speechWatchdogRef.current);
          speechWatchdogRef.current = null;
        }

        if (!window.speechSynthesis) {
          isSpeakingRef.current = true;
          setIsSpeaking(true);
          setIsListening(false);
          speechWatchdogRef.current = setTimeout(() => {
            resumeListening();
          }, Math.min(9000, Math.max(2500, text.length * 60)));
          return;
        }

        window.speechSynthesis.cancel();

        isSpeakingRef.current = true;
        setIsSpeaking(true);
        setIsListening(false);
        setSpeakingVolume(55);

        let animTick = 0;
        const speechTimer = setInterval(() => {
          if (!isSpeakingRef.current) {
            clearInterval(speechTimer);
            return;
          }
          animTick++;
          const vol = 30 + Math.sin(animTick * 0.45) * 25 + Math.random() * 20;
          setSpeakingVolume(Math.round(vol));
        }, 110);

        const finishSpeech = () => {
          clearInterval(speechTimer);
          if (speechWatchdogRef.current) {
            clearTimeout(speechWatchdogRef.current);
            speechWatchdogRef.current = null;
          }
          activeUtteranceRef.current = null;
          resumeListening();
        };

        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.02;
        utterance.pitch = 1.04;
        utterance.volume = appVolumeRef.current / 100;
        utterance.lang = speechLangRef.current || 'bn-BD';
        activeUtteranceRef.current = utterance;

        utterance.onend = finishSpeech;
        utterance.onerror = finishSpeech;

        // Safety fallback for mobile/WebView browsers where speechSynthesis.onend sometimes stalls
        const maxEstimatedMs = Math.min(25000, Math.max(4500, text.length * 110));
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

      const askNexto = async (userTranscript: string) => {
        const text = userTranscript.trim();
        if (!text || isSpeakingRef.current || isThinkingRef.current) return;

        if (silenceTimeoutRef.current) {
          clearTimeout(silenceTimeoutRef.current);
          silenceTimeoutRef.current = null;
        }

        manualTurnActiveRef.current = false;
        setManualTurnActive(false);

        try {
          recognition.stop();
        } catch {
          // ignore
        }

        isThinkingRef.current = true;
        setIsListening(false);
        setIsThinking(true);
        setIsSpeaking(false);
        setSpeakingVolume(18);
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
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ message: text, history: historySnapshot }),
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
            speakText(cleanReply);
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

        // In manual continuous turn mode, wait for the user's 2nd button click
        if (manualTurnActiveRef.current) {
          if (silenceTimeoutRef.current) {
            clearTimeout(silenceTimeoutRef.current);
            silenceTimeoutRef.current = null;
          }
          return;
        }

        // Only reset silence timer when transcript changes or finalized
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
              askNexto(transcriptRef.current);
            }
          }, hasNewFinal ? 850 : FALLBACK_SILENCE_MS);
        }
      };

      recognition.onerror = (e: any) => {
        console.warn('Speech recognition warning:', e?.error);
        if (e?.error === 'not-allowed') {
          setError('Microphone access was denied. Please allow microphone permission in your browser.');
        }
      };

      recognition.onend = () => {
        if (!isOpenRef.current || !isFallbackRef.current) return;
        if (isSpeakingRef.current || isThinkingRef.current) return;

        // Preserve accumulated text when restarting speech engine across pauses
        if (transcriptRef.current.trim()) {
          committedTranscriptRef.current = transcriptRef.current.trim();
        }
        lastResultTextRef.current = committedTranscriptRef.current;

        // If user was NOT in manual mode and stopped speaking cleanly before timer fired, answer shortly
        if (!manualTurnActiveRef.current && transcriptRef.current.trim() && !silenceTimeoutRef.current) {
          silenceTimeoutRef.current = setTimeout(() => {
            if (
              !manualTurnActiveRef.current &&
              transcriptRef.current.trim() &&
              !isSpeakingRef.current &&
              !isThinkingRef.current
            ) {
              askNexto(transcriptRef.current);
            }
          }, 500);
        }

        try {
          recognition.start();
        } catch {
          // ignore restart collision
        }
      };

      try {
        recognition.start();
      } catch (err) {
        console.warn('Recognition start error:', err);
      }
    },
    [onVolumeChange],
  );

  const startSession = useCallback(async () => {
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
        throw new Error('Microphone access is not supported in this browser or requires an HTTPS connection.');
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
      mediaStreamRef.current = stream;

      const isVercel =
        typeof window !== 'undefined' &&
        (window.location.hostname.endsWith('.vercel.app') ||
          window.location.hostname.includes('vercel'));

      if (isVercel) {
        startWebSpeechFallback(audioContext, stream);
        return;
      }

      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      const sampleBuffer = new Uint8Array(128);
      const monitorOutput = () => {
        const ctx = audioContextRef.current;
        if (!ctx || isFallbackRef.current) return;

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
        setSpeakingVolume(hasScheduledAudio ? Math.max(18, outVol) : 0);

        monitorRafRef.current = requestAnimationFrame(monitorOutput);
      };
      monitorRafRef.current = requestAnimationFrame(monitorOutput);

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/api/live?voiceName=${encodeURIComponent(voiceName)}`;
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
        wsRef.current = ws;
      } catch {
        startWebSpeechFallback(audioContext, stream);
        return;
      }

      let streamingStarted = false;

      const fallbackTimer = setTimeout(() => {
        if (!streamingStarted && wsRef.current) {
          console.log('WebSocket connection timed out, activating fallback mode.');
          try {
            wsRef.current.close();
          } catch {
            // ignore
          }
          wsRef.current = null;
          startWebSpeechFallback(audioContext, stream);
        }
      }, 1500);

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
          const calculatedVolume = Math.min(100, rms * 500);
          setListeningVolume(calculatedVolume);
          onVolumeChange?.(calculatedVolume);

          // Avoid sending ambient speaker echo while Nexto is speaking unless user loudly interrupts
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
            // Auto-call VAD end-of-turn signal so Gemini replies immediately after user stops talking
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

          // Skip sending pure silent room noise after turn end so Gemini doesn't keep waiting
          if (!hasSpokenInTurnRef.current && !manualTurnActiveRef.current && rms < SPEECH_RMS_THRESHOLD) {
            return;
          }

          const targetSampleRate = 16000;
          const sourceSampleRate = audioContext.sampleRate;

          let finalData = inputData;
          if (sourceSampleRate !== targetSampleRate) {
            const ratio = sourceSampleRate / targetSampleRate;
            const newLength = Math.round(inputData.length / ratio);
            const result = new Float32Array(newLength);

            for (let i = 0; i < newLength; i++) {
              const originalIndex = i * ratio;
              const index1 = Math.floor(originalIndex);
              const index2 = Math.ceil(originalIndex);
              const fraction = originalIndex - index1;

              const val1 = inputData[index1] || 0;
              const val2 = inputData[index2] || 0;
              result[i] = val1 + (val2 - val1) * fraction;
            }
            finalData = result;
          }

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
            setError(msg.message || 'Connection error occurred.');
            setIsConnecting(false);
            isThinkingRef.current = false;
            setIsThinking(false);
          }
        } catch (err) {
          console.error('Failed to parse live message:', err);
        }
      };

      ws.onerror = () => {
        clearTimeout(fallbackTimer);
        if (!streamingStarted) {
          console.log('WebSocket errored before ready, activating fallback mode.');
          startWebSpeechFallback(audioContext, stream);
        } else {
          setError('Voice connection error occurred.');
          setIsConnecting(false);
        }
      };

      ws.onclose = () => {
        clearTimeout(fallbackTimer);
        if (!streamingStarted) {
          console.log('WebSocket closed before ready, activating fallback mode.');
          startWebSpeechFallback(audioContext, stream);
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
  }, [playAudioChunk, voiceName, onVolumeChange, stopSession, startWebSpeechFallback]);

  useEffect(() => {
    if (isOpen) {
      startSession();
    } else {
      stopSession();
    }
    return () => {
      stopSession();
    };
  }, [isOpen, startSession, stopSession]);

  if (!isOpen) return null;

  const submitCurrentSpeech = () => {
    if (silenceTimeoutRef.current) {
      clearTimeout(silenceTimeoutRef.current);
      silenceTimeoutRef.current = null;
    }

    if (isFallbackRef.current) {
      const text = transcriptRef.current.trim() || liveTranscript.trim();
      if (text && askNextoRef.current && !isSpeakingRef.current && !isThinkingRef.current) {
        askNextoRef.current(text);
      } else {
        setError('কিছু শোনা যায়নি — কথা বলে আবার চাপুন বা স্বাভাবিকভাবে কথা বলুন।');
      }
      return;
    }

    // Live WebSocket mode: flush audio stream immediately so Gemini answers now
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsSilenceSentRef.current = true;
      hasSpokenInTurnRef.current = false;
      isThinkingRef.current = true;
      setIsThinking(true);
      setNextoReply('');
      wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
    }
  };

  // Optional 2-click continuous turn toggle:
  // 1st click: start uninterrupted continuous speaking (no cutoff on pauses)
  // 2nd click: finish speaking & send immediately to Nexto
  const handleManualTurnToggle = () => {
    if (isConnecting || isSpeaking || isThinking) return;

    if (!manualTurnActive) {
      // 1st click: enter uninterrupted speaking mode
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
      // 2nd click: user finished speaking -> submit now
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
        <div className="relative h-68 sm:h-76 w-full bg-gradient-to-b from-sky-50 via-blue-50/70 to-white border-b border-slate-100 flex items-center justify-center">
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
        <div className="p-5 space-y-3.5 max-h-[54vh] overflow-y-auto">
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold text-slate-900">{statusTitle}</h3>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">{statusSubtitle}</p>
          </div>

          {/* Language Selector */}
          <div className="flex items-center justify-between text-[11px] text-slate-500 px-1">
            <span className="flex items-center gap-1 font-medium">
              <Globe size={13} className="text-slate-400" /> Language / ভাষা:
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSpeechLang('bn-BD')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                  speechLang === 'bn-BD'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                }`}
              >
                🇧🇩 বাংলা
              </button>
              <button
                type="button"
                onClick={() => setSpeechLang('en-US')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                  speechLang === 'en-US'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                }`}
              >
                🇺🇸 English
              </button>
            </div>
          </div>

          {/* Optional 2-Click Continuous Talk / Done Speaking Toggle */}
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
                  <span>বলা শেষ — এখনই উত্তর দিন (Tap to Finish)</span>
                </>
              ) : (
                <>
                  <Mic size={16} className="shrink-0" />
                  <span>কথা বলুন (অপশনাল) • Tap to Talk</span>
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
                onClick={() => startSession()}
                className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm transition-colors cursor-pointer"
              >
                <RefreshCw size={14} />
                <span>Allow Microphone & Try Again</span>
              </button>
            </div>
          )}

          {emotes.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider flex items-center justify-center gap-1">
                <NextoLogo className="w-4 h-4" brightness={brightness} /> Quick Emotes
              </div>
              <div className="flex flex-wrap justify-center gap-1.5 max-h-20 overflow-y-auto py-0.5">
                {emotes.map((emote) => (
                  <button
                    key={emote.id}
                    onClick={() => {
                      setActiveEmote(emote);
                      setEmoteTriggerId((n) => n + 1);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 border transition-all cursor-pointer ${
                      activeEmote?.id === emote.id
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200'
                    }`}
                  >
                    <span>{emote.icon}</span>
                    <span>{emote.name}</span>
                  </button>
                ))}
              </div>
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
