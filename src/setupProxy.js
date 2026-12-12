// CRA dev-server proxy: forwards API and upload requests to the local
// Express backend so the frontend can use same-origin /api URLs in every
// environment. Only active during `npm start` — production builds are
// unaffected (Vercel rewrites handle routing there).
const { createProxyMiddleware } = require('http-proxy-middleware');

const API_TARGET = process.env.REACT_APP_PROXY_TARGET || 'http://localhost:5000';

module.exports = function (app) {
  app.use('/api', createProxyMiddleware({ target: API_TARGET, changeOrigin: true }));
  app.use('/uploads', createProxyMiddleware({ target: API_TARGET, changeOrigin: true }));
};
