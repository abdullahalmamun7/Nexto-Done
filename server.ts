import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  type LiveServerMessage,
} from '@google/genai';
import { SYSTEM_INSTRUCTION } from './constants.js';
import { createApp, getAiClient } from './server/app.js';
import { safeServerError, verifyWebSocketClient } from './server/securityMiddleware.js';

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir']);

let cachedLiveAi: GoogleGenAI | null = null;
function getLiveAiClient(): GoogleGenAI {
  if (!cachedLiveAi) {
    cachedLiveAi = getAiClient('v1beta');
  }
  return cachedLiveAi;
}

async function startServer() {
  const app = createApp();

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/api/live', maxPayload: 256 * 1024 });

  wss.on('connection', async (clientWs: WebSocket, req: http.IncomingMessage) => {
    const reqUrl = new URL(req.url || '/api/live', `http://${req.headers.host || 'localhost'}`);
    const sealParam = reqUrl.searchParams.get('seal') || undefined;
    if (!verifyWebSocketClient(req, sealParam)) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'error', message: 'Unauthorized origin or session.' }));
        clientWs.close(1008, 'Unauthorized');
      }
      return;
    }

    const requestedVoice = reqUrl.searchParams.get('voiceName') || 'Zephyr';
    const voiceName = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'Zephyr';
    const requestedLang = reqUrl.searchParams.get('lang') === 'en-US' ? 'en-US' : 'bn-BD';
    const liveSystemInstruction =
      requestedLang === 'bn-BD'
        ? `${SYSTEM_INSTRUCTION}\n\nVOICE CONVERSATION LANGUAGE: The user has selected Bengali (Bangla). You MUST understand their speech in Bengali or English and ALWAYS reply aloud in natural, polite spoken Bengali (বাংলা). Keep answers concise and conversational.`
        : `${SYSTEM_INSTRUCTION}\n\nVOICE CONVERSATION LANGUAGE: The user has selected English. You MUST always reply aloud in natural, polite spoken English. Keep answers concise and conversational.`;

    let ai: GoogleGenAI;
    try {
      ai = getLiveAiClient();
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'error', message: safeServerError(err, 'Voice service is not configured.') }));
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
          // ignore close errors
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
        const payload = JSON.parse(rawData.toString()) as { type?: string; audio?: string };

        if (payload.type === 'audio_stream_end') {
          if (liveSession) {
            liveSession.sendRealtimeInput({ audioStreamEnd: true });
          }
          return;
        }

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
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          systemInstruction: liveSystemInstruction,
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

            if (serverContent.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'input_transcript',
                  text: serverContent.inputTranscription.text,
                }),
              );
            }

            if (serverContent.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'output_transcript',
                  text: serverContent.outputTranscription.text,
                }),
              );
            }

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

            if (serverContent.turnComplete) {
              clientWs.send(JSON.stringify({ type: 'turn_complete' }));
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
            message: safeServerError(err, 'Failed to establish voice session.'),
          }),
        );
      }
      closeAll();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Nexto server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
