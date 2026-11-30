const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const jadwalController = require('../controllers/jadwalController');

const router = express.Router();

router.use(authMiddleware);

router.get('/', requireRoles('ADMIN', 'ASISTEN'), jadwalController.listJadwal);
router.get('/:jadwalId/pertemuan', requireRoles('ADMIN', 'ASISTEN'), jadwalController.listPertemuanJadwal);
router.post('/:jadwalId/pertemuan', requireRoles('ADMIN', 'ASISTEN'), jadwalController.createPertemuanJadwal);
router.put('/:jadwalId/pertemuan/:pertemuanId', requireRoles('ADMIN', 'ASISTEN'), jadwalController.updatePertemuanJadwal);
router.delete('/:jadwalId/pertemuan/:pertemuanId', requireRoles('ADMIN', 'ASISTEN'), jadwalController.deletePertemuanJadwal);

router.get('/:id', requireRoles('ADMIN', 'ASISTEN'), jadwalController.getJadwalById);
router.post('/', requireRoles('ADMIN'), jadwalController.createJadwal);
router.put('/:id', requireRoles('ADMIN'), jadwalController.updateJadwal);
router.delete('/:id', requireRoles('ADMIN'), jadwalController.deleteJadwal);

module.exports = router;
