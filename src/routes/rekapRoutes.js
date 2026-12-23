const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const rekapController = require('../controllers/rekapController');

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN'));

router.get('/gaji', rekapController.getRekapGaji);
router.post('/gaji/cetak', rekapController.cetakRekapGaji);
router.get('/gaji/arsip', rekapController.listRekapArsip);
router.put('/gaji/:id', rekapController.updateRekapArsip);
router.delete('/gaji/:id', rekapController.deleteRekapArsip);

module.exports = router;
