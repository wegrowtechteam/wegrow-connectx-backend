import express from 'express';
import { Chat } from '../models/Chat.js';
import { Message } from '../models/Message.js';
import { User } from '../models/User.js';
import { protect } from '../middleware/auth.js';
import { processMentionsAndNotify } from '../services/mentionService.js';

const router = express.Router();

// @route   GET /api/chats
// List all chats for current user
router.get('/', protect, async (req, res) => {
  try {
    const chats = await Chat.find({
      participants: req.user._id
    })
      .populate('participants', 'name email title department avatar color status statusMessage lastActive')
      .populate('lastMessage.sender', 'name')
      .sort({ updatedAt: -1 });

    res.json({ success: true, chats });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/chats
// Create or get direct chat with participant(s)
router.post('/', protect, async (req, res) => {
  try {
    const { participantIds, participants, name, type } = req.body;
    const rawIds = participantIds?.length ? participantIds : participants;

    if (!rawIds || !rawIds.length) {
      return res.status(400).json({ success: false, message: 'participantIds is required' });
    }

    const allParticipants = Array.from(new Set([
      req.user._id.toString(),
      ...rawIds.map(id => (id?._id || id).toString())
    ]));

    // If direct chat between 2 users, check if one already exists
    if (allParticipants.length === 2 && type !== 'group') {
      const existing = await Chat.findOne({
        type: 'direct',
        participants: { $all: allParticipants, $size: 2 }
      }).populate('participants', 'name email title department avatar color status statusMessage lastActive');

      if (existing) {
        return res.json({ success: true, chat: existing });
      }
    }

    const chat = await Chat.create({
      type: allParticipants.length > 2 || type === 'group' ? 'group' : 'direct',
      name: name || '',
      participants: allParticipants,
      unreadCounts: {}
    });

    const populated = await Chat.findById(chat._id)
      .populate('participants', 'name email title department avatar color status statusMessage lastActive');

    res.status(201).json({ success: true, chat: populated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/chats/:chatId
// Get single chat metadata by ID
router.get('/:chatId', protect, async (req, res) => {
  try {
    const chat = await Chat.findOne({
      _id: req.params.chatId,
      participants: req.user._id
    })
      .populate('participants', 'name email title department avatar color status statusMessage lastActive')
      .populate('lastMessage.sender', 'name');

    if (!chat) {
      return res.status(404).json({ success: false, message: 'Chat not found' });
    }

    res.json({ success: true, chat });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/chats/:chatId/messages
// Get message history in chat
router.get('/:chatId/messages', protect, async (req, res) => {
  try {
    const chat = await Chat.findOne({
      _id: req.params.chatId,
      participants: req.user._id
    });

    if (!chat) {
      return res.status(404).json({ success: false, message: 'Chat not found' });
    }

    const messages = await Message.find({ chatId: chat._id })
      .populate('sender', 'name email title department avatar color')
      .populate('reactions.users', 'name')
      .sort({ createdAt: 1 });

    res.json({ success: true, messages });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/chats/:chatId/read
// Mark a chat as read for the current user
router.put('/:chatId/read', protect, async (req, res) => {
  try {
    const chat = await Chat.findOne({
      _id: req.params.chatId,
      participants: req.user._id
    });

    if (!chat) {
      return res.status(404).json({ success: false, message: 'Chat not found' });
    }

    if (!chat.unreadCounts) {
      chat.unreadCounts = new Map();
    }
    const userIdStr = req.user._id.toString();
    chat.unreadCounts.set(userIdStr, 0);
    chat.markModified('unreadCounts');
    await chat.save();

    const unreadCounts = Object.fromEntries(chat.unreadCounts.entries());
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${userIdStr}`).emit('chat:read', {
        chatId: chat._id,
        userId: userIdStr,
        unreadCounts
      });
    }

    res.json({ success: true, chatId: chat._id, unreadCounts });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/chats/:chatId/messages
// Send direct chat message
router.post('/:chatId/messages', protect, async (req, res) => {
  try {
    const { text, attachments } = req.body;
    if (!text || !text.trim()) {
      return res.status(400).json({ success: false, message: 'Message text is required' });
    }

    const chat = await Chat.findOne({
      _id: req.params.chatId,
      participants: req.user._id
    });

    if (!chat) {
      return res.status(404).json({ success: false, message: 'Chat not found' });
    }

    const message = await Message.create({
      chatId: chat._id,
      sender: req.user._id,
      text: text.trim(),
      attachments: attachments || []
    });

    // Update chat last message and increment unread counts for other participants
    chat.lastMessage = {
      text: text.trim(),
      sender: req.user._id,
      timestamp: new Date()
    };
    if (!chat.unreadCounts) {
      chat.unreadCounts = new Map();
    }
    const senderIdStr = req.user._id.toString();
    chat.participants.forEach(pId => {
      const pidStr = pId.toString();
      if (pidStr !== senderIdStr) {
        chat.unreadCounts.set(pidStr, (chat.unreadCounts.get(pidStr) || 0) + 1);
      }
    });
    chat.markModified('unreadCounts');
    await chat.save();

    const populated = await Message.findById(message._id)
      .populate('sender', 'name email title department avatar color')
      .populate('reactions.users', 'name');

    const unreadCountsObj = chat.unreadCounts instanceof Map
      ? Object.fromEntries(chat.unreadCounts.entries())
      : (chat.unreadCounts || {});

    const io = req.app.get('io');
    if (io) {
      io.to(`chat:${chat._id}`).emit('chat:message:new', {
        chatId: chat._id,
        message: populated
      });

      // Also notify each participant directly
      chat.participants.forEach(pId => {
        io.to(`user:${pId}`).emit('chat:updated', {
          chatId: chat._id,
          lastMessage: chat.lastMessage,
          unreadCounts: unreadCountsObj,
          message: populated
        });
      });
    }

    // Process mentions and notify via Resend & in-app Activity
    processMentionsAndNotify({
      text: text.trim(),
      sender: populated.sender || req.user,
      contextType: 'chat',
      contextName: chat.name || 'Direct Chat',
      contextId: chat._id,
      messageId: message._id,
      io
    }).catch(err => console.warn('[Mentions Error]', err.message));

    res.status(201).json({ success: true, message: populated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
