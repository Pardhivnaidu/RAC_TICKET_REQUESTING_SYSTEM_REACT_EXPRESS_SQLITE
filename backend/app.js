import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { createAuthRouter } from './routes/authRoutes.js';
import trainRoutes from './routes/trainRoutes.js';
import bookingRoutes from './routes/bookingRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import racRoutes from './routes/racRoutes.js';
import supervisorRoutes from './routes/supervisorRoutes.js';
import { csrfProtection } from './middleware/csrfMiddleware.js';
import { errorHandler } from './middleware/errorMiddleware.js';

dotenv.config();

export function createApp() {
  const app = express();
  const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim());

  app.set('trust proxy', 1);
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(csrfProtection);

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'rac-railway-api' }));
  app.use('/api/auth', createAuthRouter());
  app.use('/api/trains', trainRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/rac', racRoutes);
  app.use('/api/supervisor', supervisorRoutes);

  app.use('/api', (_req, res) =>
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } })
  );

  app.use(errorHandler);
  return app;
}
