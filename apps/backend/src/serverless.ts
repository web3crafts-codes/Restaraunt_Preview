import type { Request, Response } from 'express';
import { createConfiguredApp } from './app-factory';

type ExpressHandler = (req: Request, res: Response) => void;

let cachedHandler: ExpressHandler | null = null;
let initPromise: Promise<ExpressHandler> | null = null;

async function getHandler(): Promise<ExpressHandler> {
  if (cachedHandler) return cachedHandler;
  if (!initPromise) {
    initPromise = createConfiguredApp().then(async (app) => {
      await app.init();
      const instance = app.getHttpAdapter().getInstance() as ExpressHandler;
      cachedHandler = instance;
      return instance;
    });
  }
  return initPromise;
}

/**
 * Vercel serverless entry point for the NestJS API. Caches the initialized
 * Express instance across warm invocations.
 */
export default async function handler(req: Request, res: Response) {
  const expressApp = await getHandler();
  return expressApp(req, res);
}
