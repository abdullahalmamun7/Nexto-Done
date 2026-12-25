import express, { type Express, type Request, type Response } from 'express';
import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import { SYSTEM_INSTRUCTION } from '../constants.js';
import type { Message } from '../types.js';
import { registerGitHubRoutes } from './githubRoutes.js';
import { registerVercelRoutes } from './vercelRoutes.js';
import { registerCodeAgentRoutes } from './codeAgentRoutes.js';
import { registerNextAuthRoutes } from './nextAuthRoutes.js';
import {
  applySecurityHeaders,
  createRateLimiter,
  requireClientAttestation,
  safeServerError,
} from './securityMiddleware.js';

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
const chatRateLimit = createRateLimiter({ keyPrefix: 'chat-stream', windowMs: 60 * 1000, max: 35 });
const voiceRateLimit = createRateLimiter({ keyPrefix: 'voice-api', windowMs: 60 * 1000, max: 50 });
const ALLOWED_TTS_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir']);
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
  'audio/mp3',
  'audio/mpeg',
  'audio/mp4',
]);

let cachedTtsAi: GoogleGenAI | null = null;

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

export function getTtsAiClient(): GoogleGenAI {
  if (!cachedTtsAi) {
    cachedTtsAi = getAiClient('v1beta');
  }
  return cachedTtsAi;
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
  app.disable('x-powered-by');
  app.use(applySecurityHeaders);
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        if (req.url && req.url.startsWith('/api/vercel/webhook')) {
          (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
        }
      },
    }),
  );

  app.get(['/api', '/api/', '/api/health'], (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  registerGitHubRoutes(app);
  registerVercelRoutes(app);
  registerCodeAgentRoutes(app, () => getAiClient());
  registerNextAuthRoutes(app);

  app.post('/api/chat/stream', chatRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const body = req.body as {
      history?: Message[];
      message?: string;
      imageBase64?: string;
      voiceMode?: boolean;
      language?: string;
    };

    const userMessageText = typeof body?.message === 'string' ? body.message.slice(0, 24_000) : '';
    const rawImage = typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const imageBase64 = rawImage && rawImage.length <= 5_000_000 ? rawImage : undefined;
    const rawHistory = Array.isArray(body?.history) ? body.history : [];
    const voiceMode = Boolean(body?.voiceMode);
    const voiceLang = body?.language === 'bn-BD' ? 'bn-BD' : 'en-US';

    if (!userMessageText.trim() && !imageBase64) {
      res.status(400).json({ error: 'A message or image is required.' });
      return;
    }

    let ai: GoogleGenAI;
    try {
      ai = getAiClient();
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'AI service is not configured.') });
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

    const effectiveInstruction = voiceMode
      ? voiceLang === 'bn-BD'
        ? `${SYSTEM_INSTRUCTION}\n\nVOICE ASSISTANT MODE (BANGLA): You MUST reply strictly in natural, fluent, polite Bengali (বাংলা ভাষায় ও বাংলা অক্ষরে উত্তর দিন), even if the user greets briefly or mixes English words. Keep responses clear and spoken-friendly (1 to 4 sentences), with no markdown formatting, asterisks, or emojis.`
        : `${SYSTEM_INSTRUCTION}\n\nVOICE ASSISTANT MODE (ENGLISH): You MUST reply strictly in natural, fluent, polite English. Keep responses clear and spoken-friendly (1 to 4 sentences), with no markdown formatting, asterisks, or emojis.`
      : SYSTEM_INSTRUCTION;

    try {
      const stream = await ai.models.generateContentStream({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction: effectiveInstruction,
          ...(voiceMode ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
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
        res.write(`data: ${JSON.stringify({ error: safeServerError(err, 'Could not complete chat response.') })}\n\n`);
        res.end();
      }
    }
  });

  app.post(['/api/voice/tts', '/api/tts'], voiceRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const requestedVoice = typeof req.body?.voiceName === 'string' ? req.body.voiceName : 'Zephyr';
    const voiceName = ALLOWED_TTS_VOICES.has(requestedVoice) ? requestedVoice : 'Zephyr';
    const lang = req.body?.language === 'bn-BD' ? 'bn-BD' : 'en-US';

    if (!rawText) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }

    const clippedText = rawText.slice(0, 1200);

    try {
      const ttsAi = getTtsAiClient();
      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: clippedText,
                speechMetadata: {
                  style:
                    lang === 'bn-BD'
                      ? 'Clear, warm, natural Bangladeshi Bengali conversational assistant voice'
                      : 'Clear, warm, natural English conversational assistant voice',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({ error: 'No audio returned from speech model.' });
        return;
      }

      res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
    } catch (err) {
      console.error('Gemini TTS error:', err);
      res.status(500).json({ error: safeServerError(err, 'Speech synthesis failed.') });
    }
  });

  app.post('/api/voice/transcribe', voiceRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
    const rawMimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.split(';')[0].trim().toLowerCase() : 'audio/wav';
    const mimeType = ALLOWED_AUDIO_MIME_TYPES.has(rawMimeType) ? rawMimeType : 'audio/wav';
    const lang = req.body?.language === 'bn-BD' ? 'bn-BD' : 'en-US';

    if (!audioBase64 || audioBase64.length > 6_000_000) {
      res.status(400).json({ error: 'Valid audio data is required.' });
      return;
    }

    try {
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text:
                lang === 'bn-BD'
                  ? 'Transcribe the spoken audio accurately in Bengali (Bangla) script, or English if spoken in English. Return only the exact words spoken with no extra commentary. If silent or unintelligible noise, return an empty string.'
                  : 'Transcribe the spoken audio accurately in English. Return only the exact words spoken with no extra commentary. If silent or unintelligible noise, return an empty string.',
            },
          ],
        },
      });

      res.json({ text: (response.text || '').trim() });
    } catch (err) {
      console.error('Audio transcription error:', err);
      res.status(500).json({ error: safeServerError(err, 'Audio transcription failed.') });
    }
  });

  app.use('/api', (req: Request, res: Response) => {
    if (!res.headersSent) {
      res.status(404).json({ error: `API route not found: ${req.method}` });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: unknown) => {
    console.error('Unhandled API server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: safeServerError(err, 'An unexpected server error occurred.') });
    }
  });

  return app;
}
