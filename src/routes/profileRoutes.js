const express = require('express');
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const profileController = require('../controllers/profileController');
const { MAX_PHOTO_BYTES } = require('../utils/supabaseStorage');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES },
});

const router = express.Router();

router.use(authMiddleware);
router.get('/', profileController.getProfile);
router.put('/', upload.single('foto'), profileController.updateProfile);

module.exports = router;
