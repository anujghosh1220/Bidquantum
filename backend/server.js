// Local development entry point. In production (Vercel) the importable
// app in ./app.js is served by api/index.js instead — no persistent
// process or WebSocket server is required.
const app = require('./app');

const port = process.env.PORT || 5000;

app.listen(port, () => {
  console.log(`BidQuantum API server running on port ${port}`);
});
