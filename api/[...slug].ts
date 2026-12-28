// Vercel catch-all serverless entry point for /api/* forwarding to NestJS.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const serverless = require('../apps/backend/dist/src/serverless');

export default serverless.default ?? serverless;
