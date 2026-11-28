const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const rekapController = require('../controllers/rekapController');

const router = express.Router();

router.use(authMiddleware);

router.get('/kehadiran', requireRoles('ADMIN', 'ASISTEN'), rekapController.getRekapKehadiran);
router.get('/gaji', requireRoles('ADMIN', 'ASISTEN'), rekapController.getRekapGaji);
router.put('/gaji/:id/status', requireRoles('ADMIN'), rekapController.updateStatusPembayaran);

module.exports = router;
