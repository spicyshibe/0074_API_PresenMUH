const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const enrollmentController = require('../controllers/enrollmentController');

const router = express.Router();

router.use(authMiddleware);

router.get('/', requireRoles('ADMIN', 'ASISTEN'), enrollmentController.listEnrollments);
router.post('/', requireRoles('ADMIN'), enrollmentController.createEnrollment);
router.put('/:id', requireRoles('ADMIN'), enrollmentController.updateEnrollment);
router.delete('/:id', requireRoles('ADMIN'), enrollmentController.deleteEnrollment);

module.exports = router;
