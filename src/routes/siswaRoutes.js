const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const siswaController = require('../controllers/siswaController');

const router = express.Router();

router.use(authMiddleware, requireRoles('SISWA'));

router.get('/jadwal', siswaController.getMyClasses);
router.get('/presensi', siswaController.getMyAttendanceHistory);

module.exports = router;
