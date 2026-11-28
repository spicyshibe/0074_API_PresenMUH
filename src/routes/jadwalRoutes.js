const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const jadwalController = require('../controllers/jadwalController');

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN', 'ASISTEN'));

router.get('/', jadwalController.listJadwal);
router.get('/:id', jadwalController.getJadwalById);
router.post('/', jadwalController.createJadwal);
router.put('/:id', jadwalController.updateJadwal);
router.delete('/:id', jadwalController.deleteJadwal);

module.exports = router;
