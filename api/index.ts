import type { Express } from 'express';
import { createApp } from '../server/app.js';

let cachedApp: Express | null = null;

function getApp(): Express {
  if (!cachedApp) {
    cachedApp = createApp();
  }
  return cachedApp;
}

export default function handler(req: any, res: any) {
  try {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/api', 'http://localhost');
    } catch {
      parsedUrl = new URL('/api', 'http://localhost');
    }

    const rawQueryPath = req.query?.path;
    const hasQueryPath = rawQueryPath !== undefined || parsedUrl.searchParams.has('path');
    const resolvedQueryPath =
      rawQueryPath !== undefined
        ? Array.isArray(rawQueryPath)
          ? rawQueryPath.join('/')
          : String(rawQueryPath)
        : (parsedUrl.searchParams.get('path') ?? '');

    const forwardedUri = req.headers?.['x-forwarded-uri'];
    const matchedPath = req.headers?.['x-matched-path'];

    if (hasQueryPath) {
      const cleanSubpath = resolvedQueryPath.replace(/^\/+|\/+$/g, '') || 'health';
      parsedUrl.searchParams.delete('path');
      const remainingQuery = parsedUrl.search;
      req.url = `/api/${cleanSubpath}${remainingQuery}`;
    } else if (typeof forwardedUri === 'string' && forwardedUri.startsWith('/api')) {
      const cleanForwarded =
        forwardedUri === '/api' || forwardedUri === '/api/' ? '/api/health' : forwardedUri;
      req.url = cleanForwarded;
    } else if (
      typeof matchedPath === 'string' &&
      matchedPath.startsWith('/api/') &&
      matchedPath !== '/api/index'
    ) {
      req.url = `${matchedPath}${parsedUrl.search}`;
    } else if (
      !req.url ||
      req.url === '/' ||
      parsedUrl.pathname === '/api' ||
      parsedUrl.pathname === '/api/'
    ) {
      req.url = `/api/health${parsedUrl.search}`;
    }

    if (!req.url.startsWith('/api') && !req.url.startsWith('/auth')) {
      req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
    }

    const app = getApp();
    return app(req, res);
  } catch (err) {
    console.error('Serverless API initialization/dispatch error:', err);
    if (!res.headersSent) {
      const payload = JSON.stringify({
        error: err instanceof Error ? err.message : 'Internal server error',
      });
      if (typeof res.status === 'function') {
        res.status(500).json(JSON.parse(payload));
      } else {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(payload);
      }
    }
  }
}
