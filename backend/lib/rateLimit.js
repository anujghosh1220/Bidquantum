// Minimal in-memory fixed-window rate limiter.
//
// Best-effort brute-force brake for credential endpoints. On serverless
// each instance keeps its own counters, so this is not a hard global
// guarantee — pair it with edge protection (Vercel WAF / Upstash) for
// strict limits. Disabled outside production unless RATE_LIMIT_ENABLED=1.

const buckets = new Map();
const MAX_KEYS = 10000;

const clientIp = (req) =>
  (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown';

const enabled = () =>
  process.env.RATE_LIMIT_ENABLED !== undefined
    ? process.env.RATE_LIMIT_ENABLED === '1'
    : process.env.NODE_ENV === 'production';

const rateLimit = ({ windowMs, max }) => (req, res, next) => {
  if (!enabled()) return next();
  const now = Date.now();
  const key = `${req.baseUrl || ''}${req.path}|${clientIp(req)}`;

  if (buckets.size > MAX_KEYS) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
    if (buckets.size > MAX_KEYS) buckets.clear();
  }

  let b = buckets.get(key);
  if (!b || b.reset <= now) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  if (b.count > max) {
    res.set('Retry-After', Math.ceil((b.reset - now) / 1000));
    return res.status(429).json({ message: 'Too many attempts — please try again later' });
  }
  next();
};

module.exports = { rateLimit };
