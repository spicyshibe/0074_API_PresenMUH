const express = require('express');
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const matakuliahController = require('../controllers/matakuliahController');

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN'));

router.get('/', matakuliahController.listMatakuliah);
router.post('/import-csv', csvUpload.single('file'), matakuliahController.importMatakuliahCsv);
router.get('/:id', matakuliahController.getMatakuliahById);
router.post('/', matakuliahController.createMatakuliah);
router.put('/:id', matakuliahController.updateMatakuliah);
router.delete('/:id', matakuliahController.deleteMatakuliah);

module.exports = router;
