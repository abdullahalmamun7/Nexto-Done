import express, { type Express, type Request, type Response } from 'express';
import {
  GoogleGenAI,
  type Content,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import { SYSTEM_INSTRUCTION } from '../constants.ts';
import type { Message } from '../types.ts';
import { registerGitHubRoutes } from './githubRoutes.ts';
import { registerCodeAgentRoutes } from './codeAgentRoutes.ts';
import { registerNextAuthRoutes } from './nextAuthRoutes.ts';

const IMAGE_DATA_URL_RE = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/;

export function getAiClient(apiVersion?: string): GoogleGenAI {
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

export function buildPartsFromInput(text: string, imageBase64?: string): Part[] {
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

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'An unexpected server error occurred.';
}

export function createApp(): Express {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Normalize request URLs so routes match whether called directly or rewritten by Vercel
  app.use((req, _res, next) => {
    if (!req.url.startsWith('/api') && !req.url.startsWith('/auth')) {
      req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: Date.now() });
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
        model: 'gemini-2.5-flash',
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

  // Catch-all handler for unhandled API endpoints returning JSON (prevents Unexpected token 'A' HTML errors)
  app.use((req: Request, res: Response) => {
    if (!res.headersSent) {
      res.status(404).json({ error: `API route not found: ${req.method} ${req.url}` });
    }
  });

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: unknown) => {
    console.error('Unhandled API server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: formatErrorMessage(err) });
    }
  });

  return app;
}
