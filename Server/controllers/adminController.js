const Admin = require('../models/Admin');

exports.checkAdminStatus = async (req, res) => {
  if (!req.userId) return res.status(401).json({ isAdmin: false, message: 'Authentication required' });
  try {
    return res.json({ isAdmin: Boolean(await Admin.exists({ userId: req.userId, status: true })) });
  } catch (error) {
    console.error('Error checking admin status:', error);
    return res.status(500).json({ error: 'Failed to check admin status', isAdmin: false });
  }
};
