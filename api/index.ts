import type { IncomingMessage, ServerResponse } from 'http';
import app from '../server.js';
import { ensureRemoteDbSynced } from '../server/db.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await ensureRemoteDbSynced();

  if (req.url) {
    const parsed = new URL(req.url, 'http://localhost');
    const rewrittenPath = parsed.searchParams.get('__path');
    if (rewrittenPath !== null) {
      parsed.searchParams.delete('__path');
      const qs = parsed.searchParams.toString();
      const cleanPath = rewrittenPath.replace(/^\/+/, '');
      req.url = cleanPath ? `/api/${cleanPath}${qs ? `?${qs}` : ''}` : `/api${qs ? `?${qs}` : ''}`;
    } else if (!parsed.pathname.startsWith('/api')) {
      const qs = parsed.searchParams.toString();
      const cleanPath = parsed.pathname.replace(/^\/+/, '');
      req.url = cleanPath ? `/api/${cleanPath}${qs ? `?${qs}` : ''}` : `/api${qs ? `?${qs}` : ''}`;
    }
  }

  return app(
    req as unknown as Parameters<typeof app>[0],
    res as unknown as Parameters<typeof app>[1]
  );
}
