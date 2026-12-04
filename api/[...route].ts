import type { IncomingMessage, ServerResponse } from 'http';
import app from '../server.ts';
import { loadDb } from '../server/db.ts';

type VercelReq = IncomingMessage & {
  url?: string;
  query?: Record<string, string | string[]>;
};

export default function handler(req: VercelReq, res: ServerResponse) {
  loadDb();

  if (req.url && !req.url.startsWith('/api')) {
    const rawRoute = req.query?.route;
    const suffix = Array.isArray(rawRoute) ? rawRoute.join('/') : rawRoute || '';
    req.url = suffix ? `/api/${suffix}` : `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }

  return app(
    req as unknown as Parameters<typeof app>[0],
    res as unknown as Parameters<typeof app>[1]
  );
}
