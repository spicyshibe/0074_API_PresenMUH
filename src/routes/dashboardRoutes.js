const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const dashboardController = require('../controllers/dashboardController');

const router = express.Router();

router.use(authMiddleware);
router.get('/asdos', requireRoles('ASDOS_INSTRUKTUR', 'ADMIN'), dashboardController.getAsdosDashboard);
router.get('/admin', requireRoles('ADMIN'), dashboardController.getAdminDashboard);

module.exports = router;
