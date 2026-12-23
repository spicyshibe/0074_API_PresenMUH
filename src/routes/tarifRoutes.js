const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const tarifController = require('../controllers/tarifController');

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN'));
router.get('/', tarifController.listTarifGaji);
router.put('/:status', tarifController.updateTarifGaji);

module.exports = router;
