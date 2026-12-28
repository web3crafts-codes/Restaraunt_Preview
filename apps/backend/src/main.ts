import { createConfiguredApp } from './app-factory';

async function bootstrap() {
  const app = await createConfiguredApp();
  const port = process.env.PORT ?? 4000;
  await app.listen(port);
  console.log(`OrderRestro API listening on :${port} (docs at /api/docs)`);
}
void bootstrap();
