const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const rekapController = require('../controllers/rekapController');

const router = express.Router();

router.use(authMiddleware);

router.get('/kehadiran', requireRoles('ADMIN', 'ASISTEN'), rekapController.getRekapKehadiran);
router.get('/gaji', requireRoles('ADMIN', 'ASISTEN'), rekapController.getRekapGaji);
router.get('/gaji/:id', requireRoles('ADMIN', 'ASISTEN'), rekapController.getRekapGajiById);
router.post('/gaji', requireRoles('ADMIN'), rekapController.createRekapGaji);
router.put('/gaji/:id', requireRoles('ADMIN'), rekapController.updateRekapGaji);
router.put('/gaji/:id/status', requireRoles('ADMIN'), rekapController.updateStatusPembayaran);
router.delete('/gaji/:id', requireRoles('ADMIN'), rekapController.deleteRekapGaji);

module.exports = router;
