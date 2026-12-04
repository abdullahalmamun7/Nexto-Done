export interface StarterTemplate {
  id: string;
  name: string;
  description: string;
  files: Record<string, string>;
}

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'react-tailwind',
    name: 'React + Tailwind App',
    description: 'Interactive React TypeScript app with Tailwind CSS and Lucide icons',
    files: {
      'src/App.tsx': `import React, { useState } from 'react';
import { Terminal, Rocket, CheckCircle2 } from 'lucide-react';

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <div className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <Rocket size={20} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white">Nexto Code Workspace</h1>
            <p className="text-sm text-slate-400">Describe what you want to build in the Vibe Chat.</p>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-slate-300">
            <CheckCircle2 size={16} className="text-emerald-400" />
            <span>Live interactive counter</span>
          </div>
          <button
            onClick={() => setCount((c) => c + 1)}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors"
          >
            Clicks: {count}
          </button>
        </div>

        <p className="text-xs text-slate-500 flex items-center gap-1.5">
          <Terminal size={14} className="text-blue-400" />
          Try asking Nexto Code to turn this into a portfolio, dashboard, or game!
        </p>
      </div>
    </div>
  );
}
`,
      'src/styles.css': `/* Custom styles applied alongside Tailwind */
body {
  margin: 0;
  font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
}
`,
      'package.json': `{
  "name": "nexto-code-project",
  "version": "1.0.0",
  "private": true,
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "lucide-react": "^0.575.0"
  }
}
`,
    },
  },
  {
    id: 'html-starter',
    name: 'HTML + CSS + JS',
    description: 'Clean static web app with separate HTML, CSS, and JavaScript files',
    files: {
      'index.html': `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>My Web App</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="container">
      <h1>Ready to Vibe Code</h1>
      <p>Edit files directly or ask Nexto Code to build your project.</p>
      <button id="actionBtn">Click Me</button>
      <p id="status" class="status"></p>
    </main>
    <script src="app.js"></script>
  </body>
</html>
`,
      'styles.css': `* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #0f172a;
  color: #f8fafc;
  font-family: system-ui, -apple-system, sans-serif;
}

.container {
  max-width: 440px;
  width: 90%;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 16px;
  padding: 32px;
  text-align: center;
}

button {
  margin-top: 12px;
  padding: 10px 20px;
  border-radius: 10px;
  border: none;
  background: #2563eb;
  color: white;
  font-weight: 600;
  cursor: pointer;
}

button:hover {
  background: #1d4ed8;
}

.status {
  margin-top: 14px;
  color: #93c5fd;
  font-size: 14px;
}
`,
      'app.js': `let clicks = 0;
const btn = document.getElementById('actionBtn');
const statusEl = document.getElementById('status');

btn?.addEventListener('click', () => {
  clicks += 1;
  if (statusEl) {
    statusEl.textContent = \`Clicked \${clicks} time\${clicks === 1 ? '' : 's'}\`;
  }
});
`,
    },
  },
];
