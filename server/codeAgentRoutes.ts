import { type Express, type Request, type Response } from 'express';
import {
  type Content,
  type FunctionDeclaration,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
  Type,
} from '@google/genai';

const IMAGE_DATA_URL_RE = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/;

const CODE_AGENT_SYSTEM_INSTRUCTION = `You are Nexto Code, an elite AI software engineer and vibe-coding agent (similar to Claude Code and Google Antigravity).
You work directly inside the user's live workspace. You inspect files, plan clean architecture, and write complete, production-ready code.

Capabilities & Rules:
1. Always inspect relevant project files using \`list_files\`, \`read_file\`, or \`search_files\` before modifying an unfamiliar codebase.
2. When creating or editing code, write COMPLETE, working, clean code—never leave TODO placeholders, truncated stubs, or mock functions.
3. For web apps, remember the built-in live preview supports BOTH:
   - Vanilla HTML + CSS + JS (\`index.html\` + linked CSS/JS files)
   - React + TypeScript/JSX + Tailwind CSS (\`src/App.tsx\` or \`App.tsx\`, with \`react\`, \`react-dom\`, \`lucide-react\`, and relative imports like \`./components/Foo\` or \`./utils/bar\`).
   Ensure the entry file (\`src/App.tsx\`, \`App.tsx\`, or \`index.html\`) is valid and renders cleanly without external build steps.
4. Keep your response concise and helpful: summarize what files you created or updated, any key architecture choices, and reply in the same language the user used (e.g., Bengali or English).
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
];

function sanitizePath(rawPath: string): string | null {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('\0')) return null;
  const parts = cleaned.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

export function registerCodeAgentRoutes(app: Express, getAiClient: () => GoogleGenAI) {
  app.post('/api/code/agent', async (req: Request, res: Response) => {
    const body = req.body as {
      prompt?: string;
      imageBase64?: string;
      files?: Record<string, string>;
      activeFilePath?: string;
      consoleErrors?: string[];
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    };

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const imageBase64 = typeof body?.imageBase64 === 'string' ? body.imageBase64 : undefined;
    const rawFiles = body?.files && typeof body.files === 'object' ? body.files : {};
    const activeFilePath = typeof body?.activeFilePath === 'string' ? body.activeFilePath : '';
    const consoleErrors = Array.isArray(body?.consoleErrors) ? body.consoleErrors.slice(-6) : [];
    const history = Array.isArray(body?.history) ? body.history.slice(-10) : [];

    if (!prompt && !imageBase64) {
      res.status(400).json({ error: 'Prompt or screenshot is required.' });
      return;
    }

    let ai: GoogleGenAI;
    try {
      ai = getAiClient();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI not configured.' });
      return;
    }

    const workingFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawFiles)) {
      const safe = sanitizePath(k);
      if (safe && typeof v === 'string') {
        workingFiles[safe] = v;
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
          error: err instanceof Error ? err.message : 'Coding agent failed.',
        });
        res.end();
      }
    }
  });

  app.post('/api/code/commit-message', async (req: Request, res: Response) => {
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
}
