import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import { formatYmdInAppTz } from '../utils/appDayBounds.js';
import {
  DailyPointError, readDailyPoint, addDailyEntry, closeDailyPoint,
  readCallerSheet, saveCallerTotal,
} from '../services/daily-point.service.js';

const router = express.Router();
router.use(authenticate);

function handler(operation, write = false) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const result = await prisma.$transaction(async tx => {
        if (write) {
          // Une écriture peut toucher deux journées. Un verrou commun aux seuls
          // rédacteurs du journal protège solde, révision et clôture ensemble.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(210612, 1)`;
        }
        const today = formatYmdInAppTz();
        return write
          ? operation(tx, req.body ?? {}, req.user, today)
          : operation(tx, req.query.day, today);
      }, {
        isolationLevel: write ? 'ReadCommitted' : 'RepeatableRead',
        maxWait: 5000, timeout: 15000,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof DailyPointError) return res.status(error.status).json({ error: error.message });
      if (error.code === 'P2002' || error.code === 'P2034') {
        return res.status(409).json({ error: 'Écriture concurrente détectée. Actualisez le point.' });
      }
      console.error('Échec du point journalier', error.code || error.name);
      res.status(500).json({ error: 'Le point journalier est indisponible. Actualisez les données avant de réessayer.' });
    }
  };
}

router.get('/callers', authorize('ADMIN', 'GESTIONNAIRE'), handler(readCallerSheet));
router.post('/callers', authorize('ADMIN', 'GESTIONNAIRE'), handler(saveCallerTotal, true));

router.use(authorize('ADMIN'));
router.get('/', handler(readDailyPoint));
router.post('/entries', handler(addDailyEntry, true));
router.post('/close', handler(closeDailyPoint, true));

export default router;
