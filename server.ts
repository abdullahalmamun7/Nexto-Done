import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  type Content,
  type GenerateContentResponse,
  type LiveServerMessage,
  type Part,
} from '@google/genai';
import { SYSTEM_INSTRUCTION } from './constants.ts';
import type { Message } from './types.ts';
import { registerGitHubRoutes } from './server/githubRoutes.ts';
import { registerCodeAgentRoutes } from './server/codeAgentRoutes.ts';
import { registerNextAuthRoutes } from './server/nextAuthRoutes.ts';

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir']);
const IMAGE_DATA_URL_RE = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/;

function getAiClient(apiVersion?: string): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildPartsFromInput(text: string, imageBase64?: string): Part[] {
  const parts: Part[] = [];
  if (imageBase64 && typeof imageBase64 === 'string') {
    const match = imageBase64.match(IMAGE_DATA_URL_RE);
    if (match) {
      parts.push({
        inlineData: {
          mimeType: match[1],
          data: match[2],
        },
      });
    }
  }
  if (text && text.trim().length > 0) {
    parts.push({ text });
  } else if (parts.length > 0) {
    parts.push({ text: 'Please describe or respond to this image.' });
  }
  return parts;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'An unexpected server error occurred.';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  registerGitHubRoutes(app);
  registerCodeAgentRoutes(app, () => getAiClient());
  registerNextAuthRoutes(app);

  app.post('/api/chat/stream', async (req: Request, res: Response) => {
    const body = req.body as {
      history?: Message[];
      message?: string;
      imageBase64?: string;
    };

    const userMessageText = typeof body?.message === 'string' ? body.message : '';
    const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const rawHistory = Array.isArray(body?.history) ? body.history : [];

    if (!userMessageText.trim() && !imageBase64) {
      res.status(400).json({ error: 'A message or image is required.' });
      return;
    }

    let ai: GoogleGenAI;
    try {
      ai = getAiClient();
    } catch (err) {
      res.status(500).json({ error: formatErrorMessage(err) });
      return;
    }

    // Build validated multi-turn Contents array (bounded to most recent 40 turns)
    const contents: Content[] = [];
    for (const item of rawHistory.slice(-40)) {
      if (!item || (item.role !== 'user' && item.role !== 'model')) continue;
      const itemText = typeof item.content === 'string' ? item.content : '';
      const itemImage = typeof item.image === 'string' ? item.image : undefined;
      const parts = buildPartsFromInput(itemText, itemImage);
      if (parts.length > 0) {
        contents.push({
          role: item.role,
          parts,
        });
      }
    }

    const currentParts = buildPartsFromInput(userMessageText, imageBase64);
    if (currentParts.length === 0) {
      res.status(400).json({ error: 'Invalid message payload.' });
      return;
    }
    contents.push({
      role: 'user',
      parts: currentParts,
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let clientDisconnected = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
      }
    });

    try {
      const stream = await ai.models.generateContentStream({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
        },
      });

      for await (const chunk of stream) {
        if (clientDisconnected) break;
        const c = chunk as GenerateContentResponse;
        if (c.text) {
          res.write(`data: ${JSON.stringify({ text: c.text })}\n\n`);
        }
      }

      if (!clientDisconnected) {
        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        res.end();
      }
    } catch (err) {
      console.error('Gemini streaming chat error:', err);
      if (!clientDisconnected) {
        res.write(`data: ${JSON.stringify({ error: formatErrorMessage(err) })}\n\n`);
        res.end();
      }
    }
  });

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
        clientWs.send(JSON.stringify({ type: 'error', message: formatErrorMessage(err) }));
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
        model: 'gemini-3.8-live',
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
            message: formatErrorMessage(err),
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
