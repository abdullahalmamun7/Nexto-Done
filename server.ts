import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  type LiveServerMessage,
} from '@google/genai';
import { SYSTEM_INSTRUCTION } from './constants.ts';
import { createApp, getAiClient } from './server/app.ts';

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir']);

async function startServer() {
  const app = createApp();

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/api/live' });

  wss.on('connection', async (clientWs: WebSocket, req: http.IncomingMessage) => {
    const reqUrl = new URL(req.url || '/api/live', `http://${req.headers.host || 'localhost'}`);
    const requestedVoice = reqUrl.searchParams.get('voiceName') || 'Zephyr';
    const voiceName = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'Zephyr';

    let ai: GoogleGenAI;
    try {
      ai = getAiClient('v1beta');
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : 'AI client error' }));
        clientWs.close();
      }
      return;
    }

    let liveSession: Awaited<ReturnType<typeof ai.live.connect>> | null = null;
    let isClosed = false;
    const pendingAudioQueue: string[] = [];

    const closeAll = () => {
      if (isClosed) return;
      isClosed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore
        }
        liveSession = null;
      }
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close();
      }
    };

    clientWs.on('message', (rawData) => {
      if (isClosed) return;
      try {
        const payload = JSON.parse(rawData.toString()) as { audio?: string };
        if (typeof payload.audio !== 'string' || payload.audio.length === 0) return;

        if (!liveSession) {
          if (pendingAudioQueue.length < 25) {
            pendingAudioQueue.push(payload.audio);
          }
          return;
        }

        liveSession.sendRealtimeInput({
          audio: {
            data: payload.audio,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch (err) {
        console.error('Invalid client live audio message:', err);
      }
    });

    clientWs.on('close', () => {
      closeAll();
    });

    clientWs.on('error', () => {
      closeAll();
    });

    try {
      const session = await ai.live.connect({
        model: 'gemini-2.5-flash',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          systemInstruction: SYSTEM_INSTRUCTION,
        },
        callbacks: {
          onopen: () => {
            if (isClosed) return;
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'ready' }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== WebSocket.OPEN) return;
            const serverContent = message.serverContent;
            if (!serverContent) return;

            for (const part of serverContent.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(
                  JSON.stringify({
                    type: 'audio',
                    data: part.inlineData.data,
                  }),
                );
              }
            }

            if (serverContent.interrupted) {
              clientWs.send(JSON.stringify({ type: 'interrupted' }));
            }
          },
          onerror: (err) => {
            console.error('Gemini Live API error:', err);
            if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: 'error',
                  message: 'Voice connection error occurred.',
                }),
              );
            }
          },
          onclose: () => {
            closeAll();
          },
        },
      });

      if (isClosed) {
        try {
          session.close();
        } catch {
          // ignore
        }
        return;
      }

      liveSession = session;
      while (pendingAudioQueue.length > 0) {
        const queuedAudio = pendingAudioQueue.shift();
        if (queuedAudio) {
          liveSession.sendRealtimeInput({
            audio: {
              data: queuedAudio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        }
      }
    } catch (err) {
      console.error('Failed to establish Gemini Live session:', err);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'error',
            message: 'Failed to start voice session.',
          }),
        );
        clientWs.close();
      }
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer();
