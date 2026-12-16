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
    id: 'fullstack-tasks',
    name: 'Full-Stack App + API',
    description: 'React UI connected to sandboxed /api/tasks backend endpoints with local persistence',
    files: {
      'src/App.tsx': `import React, { useEffect, useState } from 'react';
import { Plus, Trash2, CheckCircle2, Circle, Server } from 'lucide-react';

interface Task {
  id: string;
  title: string;
  done: boolean;
}

export default function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);

  const loadTasks = async () => {
    const res = await fetch('/api/tasks');
    const data = await res.json();
    setTasks(data.tasks || []);
    setLoading(false);
  };

  useEffect(() => {
    loadTasks();
  }, []);

  const addTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: input.trim() }),
    });
    setInput('');
    await loadTasks();
  };

  const toggleTask = async (task: Task) => {
    await fetch('/api/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: task.id, done: !task.done }),
    });
    await loadTasks();
  };

  const deleteTask = async (id: string) => {
    await fetch('/api/tasks?id=' + encodeURIComponent(id), { method: 'DELETE' });
    await loadTasks();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 flex justify-center">
      <div className="w-full max-w-xl space-y-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-bold text-white">Full-Stack Task Workspace</h1>
            <p className="text-xs text-slate-400">Powered by /api/tasks virtual backend route</p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 font-mono">
            <Server size={14} /> API Ready
          </span>
        </div>

        <form onSubmit={addTask} className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Add a task stored via /api/tasks..."
            className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-semibold text-white flex items-center gap-1.5"
          >
            <Plus size={16} />
            Add
          </button>
        </form>

        <div className="space-y-2">
          {loading ? (
            <p className="text-sm text-slate-500">Loading tasks...</p>
          ) : tasks.length === 0 ? (
            <p className="text-sm text-slate-500">No tasks yet.</p>
          ) : (
            tasks.map((task) => (
              <div
                key={task.id}
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-900 border border-slate-800"
              >
                <button
                  onClick={() => toggleTask(task)}
                  className="flex items-center gap-3 text-left flex-1 min-w-0"
                >
                  {task.done ? (
                    <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
                  ) : (
                    <Circle size={18} className="text-slate-500 shrink-0" />
                  )}
                  <span className={\`text-sm truncate \${task.done ? 'line-through text-slate-500' : 'text-slate-100'}\`}>
                    {task.title}
                  </span>
                </button>
                <button
                  onClick={() => deleteTask(task.id)}
                  className="p-1.5 text-slate-500 hover:text-rose-400 rounded-lg"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
`,
      'api/tasks.ts': `// Virtual backend API route executed inside Nexto preview sandbox
export async function GET({ db }: any) {
  const tasks = db.get('tasks') || [
    { id: '1', title: 'Inspect api/tasks.ts backend route', done: true },
    { id: '2', title: 'Ask Nexto Code to add categories or due dates', done: false },
  ];
  return { status: 200, body: { tasks } };
}

export async function POST({ body, db }: any) {
  const tasks = db.get('tasks') || [];
  const next = [
    ...tasks,
    { id: String(Date.now()), title: String(body?.title || 'Untitled'), done: false },
  ];
  db.set('tasks', next);
  return { status: 201, body: { ok: true, tasks: next } };
}

export async function PATCH({ body, db }: any) {
  const tasks = db.get('tasks') || [];
  const next = tasks.map((t: any) => (t.id === body?.id ? { ...t, done: Boolean(body.done) } : t));
  db.set('tasks', next);
  return { status: 200, body: { ok: true, tasks: next } };
}

export async function DELETE({ query, db }: any) {
  const tasks = db.get('tasks') || [];
  const next = tasks.filter((t: any) => t.id !== query?.id);
  db.set('tasks', next);
  return { status: 200, body: { ok: true, tasks: next } };
}
`,
      'package.json': `{
  "name": "nexto-fullstack-tasks",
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
    id: 'analytics-recharts',
    name: 'Analytics Dashboard (Recharts)',
    description: 'Data dashboard showcasing npm chart libraries resolved dynamically in preview',
    files: {
      'src/App.tsx': `import React, { useState } from 'react';
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { TrendingUp, Users, DollarSign } from 'lucide-react';

const DATA = [
  { month: 'Jan', revenue: 4200, users: 180 },
  { month: 'Feb', revenue: 5800, users: 245 },
  { month: 'Mar', revenue: 5100, users: 290 },
  { month: 'Apr', revenue: 7400, users: 360 },
  { month: 'May', revenue: 8900, users: 440 },
  { month: 'Jun', revenue: 11200, users: 530 },
];

export default function App() {
  const [metric, setMetric] = useState<'revenue' | 'users'>('revenue');

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-white">Growth Overview</h1>
            <p className="text-sm text-slate-400">Powered by Recharts & Tailwind CSS</p>
          </div>
          <div className="flex bg-slate-900 border border-slate-800 p-1 rounded-lg gap-1">
            <button
              onClick={() => setMetric('revenue')}
              className={\`px-3 py-1.5 rounded-md text-xs font-medium \${metric === 'revenue' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}\`}
            >
              Revenue
            </button>
            <button
              onClick={() => setMetric('users')}
              className={\`px-3 py-1.5 rounded-md text-xs font-medium \${metric === 'users' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}\`}
            >
              Active Users
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Monthly Revenue</span>
              <DollarSign size={15} className="text-emerald-400" />
            </div>
            <p className="mt-2 text-2xl font-bold font-mono">$11,200</p>
          </div>
          <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Total Users</span>
              <Users size={15} className="text-blue-400" />
            </div>
            <p className="mt-2 text-2xl font-bold font-mono">530</p>
          </div>
          <div className="p-4 rounded-xl bg-slate-900 border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Net Growth</span>
              <TrendingUp size={15} className="text-amber-400" />
            </div>
            <p className="mt-2 text-2xl font-bold font-mono">+25.8%</p>
          </div>
        </div>

        <div className="h-72 p-4 rounded-xl bg-slate-900 border border-slate-800">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={DATA}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="month" stroke="#64748b" fontSize={12} />
              <YAxis stroke="#64748b" fontSize={12} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', color: '#f8fafc' }} />
              <Area type="monotone" dataKey={metric} stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.2} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
`,
      'package.json': `{
  "name": "nexto-analytics-dashboard",
  "version": "1.0.0",
  "private": true,
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "lucide-react": "^0.575.0",
    "recharts": "^2.15.0"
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
