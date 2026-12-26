import express from 'express';
import { User } from '../models/User.js';
import { protect } from '../middleware/auth.js';
import { getConnectedUserIds, isUserSocketConnected } from '../socket/socketHandler.js';

const router = express.Router();
const VALID_STATUSES = new Set(['available', 'busy', 'dnd', 'brb', 'away', 'offline']);

const enrichUserPresence = (userDoc) => {
  const obj = typeof userDoc.toObject === 'function' ? userDoc.toObject() : { ...userDoc };
  const uid = obj._id?.toString();
  const connected = isUserSocketConnected(uid);
  const effectiveStatus = connected ? (obj.status || 'available') : 'offline';
  obj.status = effectiveStatus;
  obj.isOnline = connected && effectiveStatus !== 'offline';
  return obj;
};

// @route   GET /api/users/online
router.get('/online', protect, async (req, res) => {
  try {
    const connectedIds = getConnectedUserIds();
    if (connectedIds.length === 0) {
      return res.json({ success: true, count: 0, onlineUserIds: [] });
    }
    const onlineUsers = await User.find({
      _id: { $in: connectedIds },
      status: { $ne: 'offline' }
    }).select('_id');
    const onlineUserIds = onlineUsers.map(u => u._id.toString());
    res.json({ success: true, count: onlineUserIds.length, onlineUserIds });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/users
router.get('/', protect, async (req, res) => {
  try {
    const { search, brand, department, branch } = req.query;
    const filter = {};

    if (brand && brand !== 'all') {
      filter.brands = brand;
    }

    if (department && department !== 'all') {
      filter.department = new RegExp(department, 'i');
    }

    if (branch && branch !== 'all') {
      filter.branch = new RegExp(branch, 'i');
    }

    if (search) {
      filter.$or = [
        { name: new RegExp(search, 'i') },
        { email: new RegExp(search, 'i') },
        { title: new RegExp(search, 'i') },
        { department: new RegExp(search, 'i') },
        { empId: new RegExp(search, 'i') },
        { branch: new RegExp(search, 'i') },
        { phone: new RegExp(search, 'i') }
      ];
    }

    const users = await User.find(filter).select('-password').sort({ name: 1 });
    const enriched = users.map(enrichUserPresence);
    res.json({ success: true, users: enriched });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/users/:id
router.get('/:id', protect, async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, user: enrichUserPresence(user) });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/users/profile
router.put('/profile', protect, async (req, res) => {
  try {
    const { name, title, department, statusMessage, avatar } = req.body;

    if (name) req.user.name = name.trim();
    if (title) req.user.title = title;
    if (department) req.user.department = department;
    if (statusMessage !== undefined) req.user.statusMessage = statusMessage;
    if (avatar) req.user.avatar = avatar;

    await req.user.save();

    res.json({ success: true, user: req.user.toSafeObject() });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/users/status
router.put('/status', protect, async (req, res) => {
  try {
    const { status, statusMessage } = req.body;
    if (status && VALID_STATUSES.has(status)) {
      req.user.status = status;
      req.user.preferredStatus = status;
    }
    if (statusMessage !== undefined) req.user.statusMessage = statusMessage;
    req.user.lastActive = new Date();

    await req.user.save();

    const safeUser = req.user.toSafeObject();
    const uid = safeUser._id.toString();
    const isOnline = isUserSocketConnected(uid) && safeUser.status !== 'offline';
    safeUser.isOnline = isOnline;

    const io = req.app.get('io');
    if (io) {
      io.emit('user:presence', {
        userId: uid,
        status: safeUser.status,
        statusMessage: safeUser.statusMessage,
        isOnline
      });
    }

    res.json({ success: true, user: safeUser });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
