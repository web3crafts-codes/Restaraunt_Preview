import type { Request, Response } from 'express';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const serverless = require('../apps/backend/dist/src/serverless');
const nestHandler = serverless.default ?? serverless;

export default async function handler(req: Request, res: Response) {
  const rawUrl = req.url ?? '/';
  const qIdx = rawUrl.indexOf('?');
  if (qIdx !== -1) {
    const params = new URLSearchParams(rawUrl.slice(qIdx + 1));
    const targetPath = params.get('__path');
    if (targetPath) {
      params.delete('__path');
      const restQs = params.toString();
      req.url = restQs ? `${targetPath}?${restQs}` : targetPath;
    }
  }
  return nestHandler(req, res);
}
