// Vercel serverless entry point forwarding /api/* to the compiled NestJS app.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const serverless = require('../apps/backend/dist/src/serverless');

export default serverless.default ?? serverless;
