const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const materiController = require('../controllers/materiController');

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN', 'ASISTEN'));

router.get('/', materiController.listMateri);
router.get('/:id', materiController.getMateriById);
router.post('/', materiController.createMateri);
router.put('/:id', materiController.updateMateri);
router.delete('/:id', materiController.deleteMateri);

module.exports = router;
