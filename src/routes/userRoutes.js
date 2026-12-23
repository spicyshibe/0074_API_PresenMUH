const express = require('express');
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRoles } = require('../middleware/roleMiddleware');
const userController = require('../controllers/userController');

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const router = express.Router();

router.use(authMiddleware, requireRoles('ADMIN'));

router.get('/', userController.listUsers);
router.post('/import-csv', csvUpload.single('file'), userController.importUsersCsv);
router.get('/:id', userController.getUserById);
router.post('/', userController.createUser);
router.put('/:id', userController.updateUser);
router.delete('/:id', userController.deleteUser);

module.exports = router;
