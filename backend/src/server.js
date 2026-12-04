import express from 'express';
import cors from 'cors';
import { pathToFileURL } from 'node:url';
import { ensureBucketsExist } from './s3Client.js';
import {
  AppError,
  getStatus,
  createRecord,
  takeBackup,
  simulateFailure,
  restoreFromBackup,
  resetDemo,
} from './drService.js';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  // Health / dashboard state endpoint
  app.get('/api/status', async (_req, res, next) => {
    try {
      const status = await getStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  // Feature 1: Create synthetic record in dr-primary
  app.post('/api/records', async (req, res, next) => {
    try {
      const record = await createRecord(req.body || {});
      res.status(201).json({ record });
    } catch (err) {
      next(err);
    }
  });

  // Feature 2: Copy all primary records to dr-backup and save timestamp
  app.post('/api/backup', async (_req, res, next) => {
    try {
      const result = await takeBackup();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Feature 3: Simulate primary failure (remember IDs, wipe primary, block create & backup)
  app.post('/api/simulate-failure', async (_req, res, next) => {
    try {
      const result = await simulateFailure();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Feature 4: Restore from dr-backup to dr-primary and return DR metrics
  app.post('/api/restore', async (_req, res, next) => {
    try {
      const report = await restoreFromBackup();
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  // Convenience endpoint to clear both buckets and reset prototype state
  app.post('/api/reset', async (_req, res, next) => {
    try {
      const result = await resetDemo();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Centralized error handler returning clean JSON messages
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    console.error('[API ERROR]', err);
    return res.status(500).json({
      error: err.message || 'Internal server error',
    });
  });

  return app;
}

const PORT = Number(process.env.PORT) || 3001;

// Start server only when executed directly (allows importing createApp in tests)
const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  ensureBucketsExist()
    .then(() => {
      const app = createApp();
      app.listen(PORT, () => {
        console.log(
          `[DR BACKEND] Listening on http://localhost:${PORT} (S3 endpoint: ${
            process.env.S3_ENDPOINT || 'http://localhost:4566'
          })`
        );
      });
    })
    .catch((err) => {
      console.error(
        '[DR BACKEND] Failed to initialize S3 buckets on startup:',
        err.message
      );
      process.exit(1);
    });
}
