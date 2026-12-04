import React, { useState, useRef, useEffect, useCallback } from 'react';
import { X, PhoneOff } from 'lucide-react';
import type { RobotEmote, RobotState } from '../types';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';

interface VoiceAssistantProps {
  isOpen: boolean;
  onClose: () => void;
  onVolumeChange?: (volume: number) => void;
  volume?: number;
  voiceName?: string;
  brightness?: number;
  emotes?: RobotEmote[];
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
  const [listeningVolume, setListeningVolume] = useState(0);
  const [speakingVolume, setSpeakingVolume] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [activeEmote, setActiveEmote] = useState<RobotEmote | null>(null);
  const [emoteTriggerId, setEmoteTriggerId] = useState(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const monitorRafRef = useRef<number>(0);
  const appVolumeRef = useRef<number>(appVolume);
  const emotesRef = useRef<RobotEmote[]>(emotes);

  useEffect(() => {
    emotesRef.current = emotes;
  }, [emotes]);

  useEffect(() => {
    appVolumeRef.current = appVolume;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = appVolume / 100;
    }
  }, [appVolume]);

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
    if (monitorRafRef.current) {
      cancelAnimationFrame(monitorRafRef.current);
      monitorRafRef.current = 0;
    }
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
      } catch (e) {
        console.log('Error closing live socket', e);
      }
      wsRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    gainNodeRef.current = null;
    outputAnalyserRef.current = null;
    sourceNodeRef.current = null;
    nextStartTimeRef.current = 0;
    setIsListening(false);
    setIsConnecting(false);
    setIsSpeaking(false);
    setListeningVolume(0);
    setSpeakingVolume(0);
    onVolumeChange?.(0);
  }, [onVolumeChange]);

  const startSession = useCallback(async () => {
    try {
      setIsConnecting(true);
      setError(null);

      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      const audioContext = new AudioContextClass({ sampleRate: 24000 });
      audioContextRef.current = audioContext;
      nextStartTimeRef.current = audioContext.currentTime;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      // Monitor AI output playback in real time so robot switches smoothly between speaking & listening
      const sampleBuffer = new Uint8Array(128);
      const monitorOutput = () => {
        const ctx = audioContextRef.current;
        if (!ctx) return;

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

        setIsSpeaking(hasScheduledAudio);
        setSpeakingVolume(hasScheduledAudio ? Math.max(18, outVol) : 0);

        monitorRafRef.current = requestAnimationFrame(monitorOutput);
      };
      monitorRafRef.current = requestAnimationFrame(monitorOutput);

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/api/live?voiceName=${encodeURIComponent(voiceName)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const startAudioStreaming = () => {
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

      let streamingStarted = false;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            data?: string;
            message?: string;
          };

          if (msg.type === 'ready' && !streamingStarted) {
            streamingStarted = true;
            startAudioStreaming();
          } else if (msg.type === 'audio' && msg.data) {
            if (!streamingStarted) {
              streamingStarted = true;
              startAudioStreaming();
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
                // ignore already stopped source
              }
            }
            nextStartTimeRef.current = audioContextRef.current?.currentTime || 0;
            setIsSpeaking(false);
            setSpeakingVolume(0);
          } else if (msg.type === 'error') {
            setError(msg.message || 'Connection error occurred.');
            setIsConnecting(false);
          }
        } catch (err) {
          console.error('Failed to parse live message:', err);
        }
      };

      ws.onerror = () => {
        setError('Voice connection error occurred.');
        setIsConnecting(false);
      };

      ws.onclose = () => {
        setIsListening(false);
        setIsSpeaking(false);
        setIsConnecting(false);
      };
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Failed to start voice session.');
      setIsConnecting(false);
      stopSession();
    }
  }, [playAudioChunk, voiceName, onVolumeChange, stopSession]);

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

  const robotState: RobotState = isConnecting
    ? 'connecting'
    : isSpeaking
      ? 'speaking'
      : isListening
        ? 'listening'
        : 'idle';

  const activeAudioLevel = isSpeaking ? speakingVolume : listeningVolume;

  const statusTitle = isConnecting
    ? 'Connecting...'
    : isSpeaking
      ? 'Nexto is Speaking...'
      : isListening
        ? 'Listening Closely...'
        : 'Ready';

  const statusSubtitle = isConnecting
    ? 'Waking up Nexto for live voice conversation...'
    : isSpeaking
      ? 'Nexto is answering your question.'
      : isListening
        ? 'Nexto has an ear tilted toward you — speak naturally!'
        : 'Tap End Call when finished.';

  return (
    <div className="fixed inset-0 bg-slate-950/60 flex items-center justify-center z-[90] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden relative border border-slate-200">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-20 p-2 rounded-full bg-white/90 text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors shadow-sm"
          aria-label="Close voice assistant"
        >
          <X size={20} />
        </button>

        {/* 3D Robot Stage */}
        <div className="relative h-72 sm:h-80 w-full bg-gradient-to-b from-sky-50 via-blue-50/70 to-white border-b border-slate-100">
          <div className="absolute top-4 left-4 z-10 px-3 py-1 rounded-full bg-white/95 border border-slate-200 shadow-sm text-xs font-semibold text-slate-700">
            {isConnecting
              ? 'Connecting'
              : isSpeaking
                ? 'Speaking'
                : isListening
                  ? 'Listening'
                  : 'Standby'}
          </div>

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
        </div>

        {/* Status & Emote Controls */}
        <div className="p-5 space-y-4">
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold text-slate-900">{statusTitle}</h3>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">{statusSubtitle}</p>
          </div>

          {error && (
            <div className="text-red-600 text-xs bg-red-50 border border-red-200 px-3 py-2 rounded-xl text-center">
              {error}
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
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 border transition-all ${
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
              className="px-6 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-full text-sm font-semibold transition-colors flex items-center gap-2"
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
