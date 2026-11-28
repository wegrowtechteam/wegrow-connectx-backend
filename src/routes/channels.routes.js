import express from 'express';
import { Channel } from '../models/Channel.js';
import { Message } from '../models/Message.js';
import { protect } from '../middleware/auth.js';

const router = express.Router();

// @route   GET /api/channels
router.get('/', protect, async (req, res) => {
  try {
    const { brandId } = req.query;
    const filter = {};
    if (brandId) filter.brandId = brandId;

    const channels = await Channel.find(filter).sort({ name: 1 });
    res.json({ success: true, channels });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/channels
router.post('/', protect, async (req, res) => {
  try {
    const { id, brandId, name, topic, isPrivate, isAnnounce } = req.body;
    if (!brandId || !name) {
      return res.status(400).json({ success: false, message: 'brandId and name are required' });
    }

    const channelId = id || `${brandId}-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;

    const existing = await Channel.findOne({ id: channelId });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Channel with this ID already exists' });
    }

    const channel = await Channel.create({
      id: channelId,
      brandId,
      name,
      topic: topic || '',
      isPrivate: !!isPrivate,
      isAnnounce: !!isAnnounce,
      createdBy: req.user._id,
      members: [req.user._id]
    });

    res.status(201).json({ success: true, channel });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/channels/:channelId
router.get('/:channelId', protect, async (req, res) => {
  try {
    const channel = await Channel.findOne({ id: req.params.channelId });
    if (!channel) {
      return res.status(404).json({ success: false, message: 'Channel not found' });
    }
    res.json({ success: true, channel });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/channels/:channelId/messages
router.get('/:channelId/messages', protect, async (req, res) => {
  try {
    const { channelId } = req.params;

    // Fetch parent messages (posts)
    const messages = await Message.find({ channelId, parentMessageId: null })
      .populate('sender', 'name email title department avatar color role')
      .populate('reactions.users', 'name')
      .sort({ createdAt: 1 });

    // Fetch all thread replies for these messages
    const messageIds = messages.map(m => m._id);
    const replies = await Message.find({ parentMessageId: { $in: messageIds } })
      .populate('sender', 'name email title department avatar color role')
      .populate('reactions.users', 'name')
      .sort({ createdAt: 1 });

    const replyMap = {};
    replies.forEach(r => {
      const pId = r.parentMessageId.toString();
      if (!replyMap[pId]) replyMap[pId] = [];
      replyMap[pId].push(r);
    });

    const messagesWithReplies = messages.map(m => {
      const obj = m.toObject();
      obj.replies = replyMap[m._id.toString()] || [];
      return obj;
    });

    res.json({ success: true, messages: messagesWithReplies });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/channels/:channelId/read
// Mark a channel as read for the current user
router.put('/:channelId/read', protect, async (req, res) => {
  try {
    const channel = await Channel.findOne({ id: req.params.channelId });
    if (!channel) {
      return res.status(404).json({ success: false, message: 'Channel not found' });
    }

    if (!channel.unreadCounts) {
      channel.unreadCounts = new Map();
    }
    const userIdStr = req.user._id.toString();
    channel.unreadCounts.set(userIdStr, 0);
    channel.markModified('unreadCounts');
    await channel.save();

    const unreadCounts = Object.fromEntries(channel.unreadCounts.entries());
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${userIdStr}`).emit('channel:read', {
        channelId: channel.id,
        userId: userIdStr,
        unreadCounts
      });
    }

    res.json({ success: true, channelId: channel.id, unreadCounts });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
