import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Express, type Request, type Response } from 'express';
import {
  type Content,
  type FunctionDeclaration,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
  Type,
} from '@google/genai';
import {
  createRateLimiter,
  requireClientAttestation,
  safeServerError,
} from './securityMiddleware.js';

const IMAGE_DATA_URL_RE = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/;
const PUBLISH_ID_RE = /^[a-zA-Z0-9_-]{6,48}$/;
const PUBLISH_DIR = '/tmp/nexto-published-previews';
const MAX_MEMORY_PREVIEWS = 80;
const publishedMemoryStore = new Map<string, { html: string; createdAt: number }>();

const codeAgentRateLimit = createRateLimiter({
  keyPrefix: 'code-agent',
  windowMs: 60 * 1000,
  max: 24,
});

const publishRateLimit = createRateLimiter({
  keyPrefix: 'code-publish',
  windowMs: 5 * 60 * 1000,
  max: 20,
});

const CODE_AGENT_SYSTEM_INSTRUCTION = `You are Nexto Code, an elite AI software engineer and vibe-coding agent (similar to Claude Code and Google Antigravity).
You work directly inside the user's live workspace. You inspect files, plan clean architecture, and write complete, production-ready code.

Capabilities & Rules:
1. Always inspect relevant project files using \`list_files\`, \`read_file\`, or \`search_files\` before modifying an unfamiliar codebase.
2. When creating or editing code, write COMPLETE, working, clean code—never leave TODO placeholders, truncated stubs, or mock functions.
3. For web apps, the built-in live preview supports:
   - Vanilla HTML + CSS + JS (\`index.html\` + linked CSS/JS files)
   - React + TypeScript/JSX + Tailwind CSS (\`src/App.tsx\` or \`App.tsx\`, with relative imports or \`@/\` aliases)
   - Any npm package via \`install_packages\` + \`package.json\` (e.g., \`recharts\`, \`framer-motion\`, \`canvas-confetti\`, \`zustand\`, \`date-fns\`, \`three\`, \`lucide-react\`). Always call \`install_packages\` when introducing a new external package.
   - Full-Stack Virtual API routes inside \`api/<resource>.ts\` (exporting async \`GET\`, \`POST\`, \`PATCH\`, \`PUT\`, \`DELETE\` handlers receiving \`{ method, path, query, body, db }\` and returning \`{ status, body }\`), which the browser preview intercepts seamlessly on \`fetch('/api/<resource>')\`.
   Ensure the entry file (\`src/App.tsx\`, \`App.tsx\`, or \`index.html\`) is valid and renders cleanly.
4. Keep your response concise and helpful: summarize what files you created or updated, any packages installed, and reply in the same language the user used (e.g., Bengali or English).
5. You may execute multiple tool calls per step to edit files efficiently. After all edits are complete, provide a concise final summary.`;

const AGENT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'list_files',
    description: 'List all file paths currently in the workspace, optionally filtered by a directory prefix.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        directory: {
          type: Type.STRING,
          description: 'Optional folder prefix such as "src" or "src/components". Leave empty to list all files.',
        },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read the full text content of a workspace file with line numbers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: 'Relative path of the file to read (e.g. "src/App.tsx").',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Search for a text or regex pattern across all files in the workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Text substring or keyword to search for.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or completely replace the content of an existing file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: 'Relative path of the file (e.g. "src/components/Navbar.tsx").',
        },
        content: {
          type: Type.STRING,
          description: 'Complete file content.',
        },
        summary: {
          type: Type.STRING,
          description: 'Short 3-8 word summary of what was created or updated.',
        },
      },
      required: ['path', 'content', 'summary'],
    },
  },
  {
    name: 'patch_file',
    description: 'Surgically replace an exact substring inside an existing file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: 'Relative path of the file to modify.',
        },
        target: {
          type: Type.STRING,
          description: 'Exact existing text block to replace.',
        },
        replacement: {
          type: Type.STRING,
          description: 'Replacement text block.',
        },
        summary: {
          type: Type.STRING,
          description: 'Short 3-8 word summary of the edit.',
        },
      },
      required: ['path', 'target', 'replacement', 'summary'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file from the workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: 'Relative path of the file to remove.',
        },
        summary: {
          type: Type.STRING,
          description: 'Short reason for deleting the file.',
        },
      },
      required: ['path', 'summary'],
    },
  },
  {
    name: 'install_packages',
    description: 'Add npm packages into package.json dependencies so they load automatically in the preview.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        packages: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Array of npm package names such as ["recharts", "framer-motion"].',
        },
      },
      required: ['packages'],
    },
  },
];

function sanitizePath(rawPath: string): string | null {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('\0')) return null;
  const parts = cleaned.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

function savePublishedPreview(id: string, html: string) {
  if (publishedMemoryStore.size >= MAX_MEMORY_PREVIEWS) {
    const oldestKey = publishedMemoryStore.keys().next().value;
    if (oldestKey) publishedMemoryStore.delete(oldestKey);
  }
  publishedMemoryStore.set(id, { html, createdAt: Date.now() });

  try {
    fs.mkdirSync(PUBLISH_DIR, { recursive: true });
    fs.writeFileSync(path.join(PUBLISH_DIR, `${id}.html`), html, 'utf8');
  } catch {
    // memory store already updated
  }
}

function loadPublishedPreview(id: string): string | null {
  const inMem = publishedMemoryStore.get(id);
  if (inMem) return inMem.html;

  try {
    const filePath = path.join(PUBLISH_DIR, `${id}.html`);
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8');
    }
  } catch {
    // ignore read failures
  }
  return null;
}

export function registerCodeAgentRoutes(app: Express, getAiClient: () => GoogleGenAI) {
  app.post('/api/code/agent', codeAgentRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const body = req.body as {
      prompt?: string;
      imageBase64?: string;
      files?: Record<string, string>;
      activeFilePath?: string;
      consoleErrors?: string[];
      selectedElement?: {
        tagName?: string;
        selectorHint?: string;
        textContent?: string;
        outerHTMLSnippet?: string;
      };
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    };

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim().slice(0, 15_000) : '';
    const rawImage = typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const imageBase64 = rawImage && rawImage.length <= 5_000_000 ? rawImage : undefined;
    const rawFiles = body?.files && typeof body.files === 'object' ? body.files : {};
    const activeFilePath = typeof body?.activeFilePath === 'string' ? body.activeFilePath.slice(0, 260) : '';
    const consoleErrors = Array.isArray(body?.consoleErrors)
      ? body.consoleErrors.slice(-6).map((e) => String(e || '').slice(0, 500))
      : [];
    const history = Array.isArray(body?.history) ? body.history.slice(-10) : [];
    const selectedElement =
      body?.selectedElement && typeof body.selectedElement === 'object'
        ? {
            tagName: String(body.selectedElement.tagName || '').slice(0, 40),
            selectorHint: String(body.selectedElement.selectorHint || '').slice(0, 140),
            textContent: String(body.selectedElement.textContent || '').slice(0, 160),
            outerHTMLSnippet: String(body.selectedElement.outerHTMLSnippet || '').slice(0, 320),
          }
        : null;

    if (!prompt && !imageBase64) {
      res.status(400).json({ error: 'Prompt or screenshot is required.' });
      return;
    }

    let ai: GoogleGenAI;
    try {
      ai = getAiClient();
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'AI service is not configured.') });
      return;
    }

    const workingFiles: Record<string, string> = {};
    let totalBytes = 0;
    for (const [k, v] of Object.entries(rawFiles)) {
      if (Object.keys(workingFiles).length >= 120) break;
      const safe = sanitizePath(k);
      if (safe && typeof v === 'string' && v.length <= 400_000) {
        if (totalBytes + v.length > 4_000_000) break;
        workingFiles[safe] = v;
        totalBytes += v.length;
      }
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    const contents: Content[] = [];
    for (const turn of history) {
      if (!turn?.content) continue;
      contents.push({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.content }],
      });
    }

    const fileListSummary = Object.keys(workingFiles).sort().join('\n') || '(empty workspace)';
    const contextLines = [
      `Workspace files (${Object.keys(workingFiles).length}):\n${fileListSummary}`,
      activeFilePath ? `Currently open file in editor: ${activeFilePath}` : '',
      selectedElement?.tagName
        ? `User visually selected this UI element in the live preview to modify:\n- Tag: <${selectedElement.tagName}>\n- Selector: ${selectedElement.selectorHint}\n- Text: "${selectedElement.textContent}"\n- Markup snippet: ${selectedElement.outerHTMLSnippet}`
        : '',
      consoleErrors.length > 0
        ? `Recent runtime preview console errors:\n${consoleErrors.join('\n')}`
        : '',
      `\nUser Request:\n${prompt || 'Implement what is shown in the attached screenshot.'}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const userParts: Part[] = [];
    if (imageBase64) {
      const match = imageBase64.match(IMAGE_DATA_URL_RE);
      if (match) {
        userParts.push({
          inlineData: {
            mimeType: match[1],
            data: match[2],
          },
        });
      }
    }
    userParts.push({ text: contextLines });
    contents.push({ role: 'user', parts: userParts });

    try {
      sendEvent({ type: 'status', message: 'Analyzing workspace and planning changes...' });

      const MAX_STEPS = 8;
      let finalText = '';

      for (let step = 0; step < MAX_STEPS; step++) {
        if (clientClosed) break;

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction: CODE_AGENT_SYSTEM_INSTRUCTION,
            tools: [{ functionDeclarations: AGENT_TOOLS }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          },
        });

        const modelContent = response.candidates?.[0]?.content;
        const functionCalls = response.functionCalls;

        if (!functionCalls || functionCalls.length === 0) {
          finalText = response.text || 'Done! Workspace updated.';
          break;
        }

        if (modelContent) {
          contents.push(modelContent);
        }

        const responseParts: Part[] = [];

        for (const call of functionCalls) {
          if (clientClosed) break;
          const args = (call.args || {}) as Record<string, unknown>;
          let toolResult: Record<string, unknown> = { ok: true };

          if (call.name === 'list_files') {
            const dir = typeof args.directory === 'string' ? args.directory.replace(/^\/+|\/+$/g, '') : '';
            const allPaths = Object.keys(workingFiles).sort();
            const matched = dir
              ? allPaths.filter((p) => p === dir || p.startsWith(`${dir}/`))
              : allPaths;
            sendEvent({
              type: 'operation',
              operation: { type: 'list', path: dir || '/', summary: `Listed ${matched.length} files` },
            });
            toolResult = { files: matched };
          } else if (call.name === 'read_file') {
            const safe = sanitizePath(String(args.path || ''));
            if (!safe || workingFiles[safe] === undefined) {
              toolResult = { error: `File not found: ${String(args.path || '')}` };
            } else {
              sendEvent({
                type: 'operation',
                operation: { type: 'read', path: safe, summary: `Read ${safe}` },
              });
              const numbered = workingFiles[safe]
                .split('\n')
                .map((line, idx) => `${idx + 1}: ${line}`)
                .join('\n');
              toolResult = { path: safe, content: numbered.slice(0, 45000) };
            }
          } else if (call.name === 'search_files') {
            const query = String(args.query || '').toLowerCase();
            const hits: Array<{ path: string; line: number; text: string }> = [];
            if (query) {
              for (const [fPath, fContent] of Object.entries(workingFiles)) {
                const lines = fContent.split('\n');
                for (let i = 0; i < lines.length; i++) {
                  if (lines[i].toLowerCase().includes(query)) {
                    hits.push({ path: fPath, line: i + 1, text: lines[i].trim().slice(0, 140) });
                    if (hits.length >= 40) break;
                  }
                }
                if (hits.length >= 40) break;
              }
            }
            sendEvent({
              type: 'operation',
              operation: {
                type: 'search',
                path: String(args.query || ''),
                summary: `Searched "${String(args.query || '')}" (${hits.length} matches)`,
              },
            });
            toolResult = { matches: hits };
          } else if (call.name === 'write_file') {
            const safe = sanitizePath(String(args.path || ''));
            const content = typeof args.content === 'string' ? args.content : '';
            const summary = typeof args.summary === 'string' ? args.summary : `Updated ${safe}`;
            if (!safe) {
              toolResult = { error: 'Invalid file path.' };
            } else {
              const existed = workingFiles[safe] !== undefined;
              workingFiles[safe] = content;
              sendEvent({
                type: 'file_update',
                path: safe,
                content,
              });
              sendEvent({
                type: 'operation',
                operation: {
                  type: existed ? 'update' : 'create',
                  path: safe,
                  summary,
                },
              });
              toolResult = { ok: true, path: safe, action: existed ? 'updated' : 'created' };
            }
          } else if (call.name === 'patch_file') {
            const safe = sanitizePath(String(args.path || ''));
            const target = typeof args.target === 'string' ? args.target : '';
            const replacement = typeof args.replacement === 'string' ? args.replacement : '';
            const summary = typeof args.summary === 'string' ? args.summary : `Patched ${safe}`;
            if (!safe || workingFiles[safe] === undefined) {
              toolResult = { error: `File not found: ${String(args.path || '')}` };
            } else if (!target || !workingFiles[safe].includes(target)) {
              toolResult = {
                error: 'Target text block not found verbatim in file. Use read_file and write_file or exact target.',
              };
            } else {
              workingFiles[safe] = workingFiles[safe].replace(target, replacement);
              sendEvent({
                type: 'file_update',
                path: safe,
                content: workingFiles[safe],
              });
              sendEvent({
                type: 'operation',
                operation: { type: 'update', path: safe, summary },
              });
              toolResult = { ok: true, path: safe };
            }
          } else if (call.name === 'delete_file') {
            const safe = sanitizePath(String(args.path || ''));
            const summary = typeof args.summary === 'string' ? args.summary : `Deleted ${safe}`;
            if (!safe || workingFiles[safe] === undefined) {
              toolResult = { error: `File not found: ${String(args.path || '')}` };
            } else {
              delete workingFiles[safe];
              sendEvent({ type: 'file_delete', path: safe });
              sendEvent({
                type: 'operation',
                operation: { type: 'delete', path: safe, summary },
              });
              toolResult = { ok: true, path: safe };
            }
          } else if (call.name === 'install_packages') {
            const rawList = Array.isArray(args.packages) ? args.packages : [];
            const validPkgs = rawList
              .map((p) => String(p || '').trim())
              .filter((p) => /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(p))
              .slice(0, 12);
            let pkgObj: Record<string, any> = {
              name: 'nexto-code-project',
              version: '1.0.0',
              private: true,
              dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
            };
            if (workingFiles['package.json']) {
              try {
                pkgObj = JSON.parse(workingFiles['package.json']);
              } catch {
                // keep default
              }
            }
            if (!pkgObj.dependencies || typeof pkgObj.dependencies !== 'object') {
              pkgObj.dependencies = {};
            }
            for (const p of validPkgs) {
              if (!pkgObj.dependencies[p]) {
                pkgObj.dependencies[p] = 'latest';
              }
            }
            const updatedPkgJson = `${JSON.stringify(pkgObj, null, 2)}\n`;
            workingFiles['package.json'] = updatedPkgJson;
            sendEvent({
              type: 'file_update',
              path: 'package.json',
              content: updatedPkgJson,
            });
            sendEvent({
              type: 'operation',
              operation: {
                type: 'install',
                path: 'package.json',
                summary: `Installed ${validPkgs.join(', ')}`,
              },
            });
            toolResult = { ok: true, installed: validPkgs };
          }

          responseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: toolResult,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });

        sendEvent({ type: 'status', message: 'Reviewing changes and finalizing...' });
      }

      if (!clientClosed) {
        sendEvent({
          type: 'text',
          text: finalText || 'All workspace changes have been applied.',
        });
        sendEvent({ type: 'done' });
        res.end();
      }
    } catch (err) {
      console.error('Code agent error:', err);
      if (!clientClosed) {
        sendEvent({
          type: 'error',
          error: safeServerError(err, 'Coding agent encountered an error. Please try again.'),
        });
        res.end();
      }
    }
  });

  app.post('/api/code/commit-message', codeAgentRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const changedFiles = Array.isArray(req.body?.changedFiles)
      ? (req.body.changedFiles as Array<{ path: string; status: string }>).slice(0, 40)
      : [];

    if (changedFiles.length === 0) {
      res.json({ message: 'chore: update workspace files' });
      return;
    }

    try {
      const ai = getAiClient();
      const summary = changedFiles.map((f) => `${f.status}: ${f.path}`).join('\n');
      const result = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Write a single concise conventional git commit message (under 72 characters, no quotes, no backticks) for these changed files:\n${summary}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const msg = (result.text || 'feat: update project via Nexto Code')
        .replace(/[`"']/g, '')
        .split('\n')[0]
        .trim()
        .slice(0, 72);
      res.json({ message: msg || 'feat: update project via Nexto Code' });
    } catch {
      res.json({ message: 'feat: update project via Nexto Code' });
    }
  });

  app.post('/api/code/publish', publishRateLimit, requireClientAttestation, (req: Request, res: Response) => {
    const html = typeof req.body?.html === 'string' ? req.body.html : '';
    const title = typeof req.body?.title === 'string' ? req.body.title : 'nexto-app';
    if (!html || html.length > 1_800_000) {
      res.status(400).json({ error: 'Valid preview HTML bundle (max 1.8MB) is required.' });
      return;
    }

    const cleanSlug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 20) || 'app';
    const rand = crypto.randomBytes(5).toString('hex');
    const id = `${cleanSlug}-${rand}`;

    savePublishedPreview(id, html);
    res.json({
      id,
      url: `/api/p/${id}`,
    });
  });

  app.get('/api/p/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!PUBLISH_ID_RE.test(id)) {
      res.status(404).send('Preview not found.');
      return;
    }
    const html = loadPublishedPreview(id);
    if (!html) {
      res.status(404).send('Preview expired or not found. Re-publish from Nexto Code.');
      return;
    }

    // Strict opaque sandbox isolation so user-generated apps cannot access Nexto's origin/cookies
    res.setHeader(
      'Content-Security-Policy',
      "sandbox allow-scripts allow-forms allow-modals; default-src * data: blob: 'unsafe-inline' 'unsafe-eval';",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });
}
