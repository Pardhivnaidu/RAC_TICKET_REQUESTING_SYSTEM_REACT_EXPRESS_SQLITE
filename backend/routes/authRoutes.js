import { Router } from 'express';
import { rateLimit, MemoryStore } from 'express-rate-limit';
import { login, logout, me, register } from '../controllers/authController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { validateBody, rules } from '../middleware/validate.js';

/** Fresh limiter per app instance so isolated test servers do not share counters. */
export function createAuthRouter() {
  const router = Router();
  const authLimiter = rateLimit({
    store: new MemoryStore(),
    windowMs: 15 * 60 * 1000,
    limit: Number(process.env.AUTH_RATE_LIMIT_MAX || 40),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Please try again later.' } },
  });

  router.post('/register', authLimiter, validateBody({
    name: rules.name,
    email: rules.email,
    password: rules.password,
  }), register);

  router.post('/login', authLimiter, validateBody({
    email: rules.email,
    password: (v) => typeof v === 'string' && v.length > 0,
  }), login);

  router.post('/logout', authenticate, logout);
  router.get('/me', authenticate, me);

  return router;
}
