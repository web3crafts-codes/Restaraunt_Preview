import { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { AppModule } from './app.module';
import { configureJsonBodyParsers } from './common/json-body-parsers';
import { noindexMiddleware } from './common/noindex.middleware';
import { uploadsDir } from './common/upload/image-upload.config';
import { mountIntegrationOpenApi } from './integrations/integration-openapi';

const KNOWN_PLACEHOLDER_JWT_SECRETS = new Set([
  'please-change-this-to-a-long-random-string',
  'change-me-to-a-long-random-string',
  'change-me',
  'changeme',
  'secret',
  'your-secret-here',
]);
const MIN_JWT_SECRET_LENGTH = 32;

const JWT_SECRET_STATE_FILE =
  process.env.JWT_SECRET_STATE_FILE ??
  (process.env.VERCEL === '1' ? '/tmp/jwt-secret' : '/data/state/jwt-secret');

function isUsableSecret(secret: string): boolean {
  return (
    secret.length >= MIN_JWT_SECRET_LENGTH &&
    !KNOWN_PLACEHOLDER_JWT_SECRETS.has(secret.toLowerCase())
  );
}

export function resolveJwtSecret(): string {
  const envSecret = (process.env.JWT_SECRET ?? '').trim();
  if (isUsableSecret(envSecret)) {
    return envSecret;
  }

  try {
    if (existsSync(JWT_SECRET_STATE_FILE)) {
      const persisted = readFileSync(JWT_SECRET_STATE_FILE, 'utf8').trim();
      if (isUsableSecret(persisted)) {
        return persisted;
      }
    }
    const generated = randomBytes(32).toString('hex');
    mkdirSync(dirname(JWT_SECRET_STATE_FILE), { recursive: true });
    writeFileSync(JWT_SECRET_STATE_FILE, generated, { mode: 0o600 });
    console.warn(
      `JWT_SECRET was not set (or was a known placeholder) — generated a random one at ${JWT_SECRET_STATE_FILE}.`,
    );
    return generated;
  } catch (err) {
    console.error(
      `Refusing to start: JWT_SECRET is invalid and could not be persisted at ${JWT_SECRET_STATE_FILE}: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}

/**
 * Creates and configures the NestJS Express application without binding a
 * TCP port, so both `main.ts` and the Vercel serverless handler share setup.
 */
export async function createConfiguredApp(): Promise<NestExpressApplication> {
  loadEnv({ path: [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')] });
  process.env.JWT_SECRET = resolveJwtSecret();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(noindexMiddleware);

  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy !== undefined && trustProxy !== '') {
    const hops = Number(trustProxy);
    if (!Number.isInteger(hops) || hops < 0 || hops > 5) {
      throw new Error(
        'TRUST_PROXY must be a whole number of proxy hops (0-5).',
      );
    }
    app.set('trust proxy', hops);
  }

  configureJsonBodyParsers(app);
  app.use(cookieParser());

  const corsOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:1995')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o && o !== '*');
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });
  app.setGlobalPrefix('api');
  app.useStaticAssets(uploadsDir(), { prefix: '/api/uploads/' });

  if (
    process.env.VERCEL !== '1' &&
    (process.env.NODE_ENV !== 'production' ||
      process.env.ENABLE_SWAGGER === 'true')
  ) {
    const config = new DocumentBuilder()
      .setTitle('OrderRestro API')
      .setDescription('REST API for the OrderRestro management system')
      .setVersion('1.0')
      .addCookieAuth('nodedr_session')
      .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'integration-key')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  mountIntegrationOpenApi(app);
  return app;
}
