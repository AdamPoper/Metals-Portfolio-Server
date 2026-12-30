import express from 'express';
import healthController from '../controllers/health-controller';

const router = express.Router();

router.get('/check', healthController.healthCheck);

export default router;