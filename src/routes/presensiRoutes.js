const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const presensiController = require('../controllers/presensiController');

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN', 'ASISTEN'));

router.get('/prepare/:jadwalId', presensiController.preparePresensi);
router.get('/', presensiController.listPresensi);
router.get('/:id', presensiController.getPresensiById);
router.post('/', presensiController.createPresensi);
router.put('/:id', presensiController.updatePresensi);
router.delete('/:id', presensiController.deletePresensi);

module.exports = router;
