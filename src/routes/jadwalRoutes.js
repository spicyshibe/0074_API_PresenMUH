const express = require('express');
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const jadwalController = require('../controllers/jadwalController');

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const router = express.Router();

router.use(authMiddleware);

router.get('/', requireRoles('ADMIN', 'ASDOS_INSTRUKTUR'), jadwalController.listJadwal);
router.post('/import-csv', requireRoles('ADMIN'), csvUpload.single('file'), jadwalController.importJadwalCsv);
router.get('/:id', requireRoles('ADMIN', 'ASDOS_INSTRUKTUR'), jadwalController.getJadwalById);
router.post('/', requireRoles('ADMIN'), jadwalController.createJadwal);
router.put('/:id', requireRoles('ADMIN'), jadwalController.updateJadwal);
router.delete('/:id', requireRoles('ADMIN'), jadwalController.deleteJadwal);

module.exports = router;
