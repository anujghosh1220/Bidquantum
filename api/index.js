// Vercel serverless entry point for the Express API.
// The Express app is importable (backend/app.js) and performs no
// app.listen() — safe for serverless. Stripe webhooks receive the raw
// body because app.js mounts the webhook route before express.json().
module.exports = require('../backend/app');
