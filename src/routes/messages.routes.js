import express from 'express';
import { Message } from '../models/Message.js';
import { Activity } from '../models/Activity.js';
import { Channel } from '../models/Channel.js';
import { User } from '../models/User.js';
import { protect } from '../middleware/auth.js';
import { processMentionsAndNotify } from '../services/mentionService.js';

const router = express.Router();

// @route   POST /api/messages
// Send post or reply to channel
router.post('/', protect, async (req, res) => {
  try {
    const { channelId, subject, text, isImportant, parentMessageId, attachments } = req.body;

    if (!channelId && !parentMessageId) {
      return res.status(400).json({ success: false, message: 'channelId or parentMessageId is required' });
    }

    if (!text || !text.trim()) {
      return res.status(400).json({ success: false, message: 'Message text is required' });
    }

    const message = await Message.create({
      channelId,
      sender: req.user._id,
      subject: subject || '',
      text: text.trim(),
      isImportant: !!isImportant,
      parentMessageId: parentMessageId || null,
      attachments: attachments || []
    });

    // If it's a thread reply, update parent's replyCount and lastReplyAt
    if (parentMessageId) {
      const parent = await Message.findById(parentMessageId);
      if (parent) {
        parent.replyCount = (parent.replyCount || 0) + 1;
        parent.lastReplyAt = new Date();
        await parent.save();

        // Notify parent message sender if different from reply sender
        if (parent.sender.toString() !== req.user._id.toString()) {
          await Activity.create({
            userId: parent.sender,
            actor: req.user._id,
            type: 'reply',
            title: `${req.user.name} replied to your post`,
            body: text.substring(0, 100),
            link: { app: 'teams', targetId: channelId, subId: parentMessageId.toString() }
          });
        }
      }
    }

    const populated = await Message.findById(message._id)
      .populate('sender', 'name email title department avatar color role')
      .populate('reactions.users', 'name');

    // Increment unread counts for channel members/users other than sender
    let targetChannelId = channelId;
    if (!targetChannelId && parentMessageId) {
      const parentMsg = await Message.findById(parentMessageId).select('channelId');
      targetChannelId = parentMsg?.channelId;
    }

    const io = req.app.get('io');
    if (targetChannelId) {
      const channel = await Channel.findOne({ id: targetChannelId });
      if (channel) {
        let recipientIds = [];
        if (channel.isPrivate && channel.members?.length) {
          recipientIds = channel.members.map(m => m.toString());
        } else {
          const allUsers = await User.find({}).select('_id');
          recipientIds = allUsers.map(u => u._id.toString());
        }

        if (!channel.unreadCounts) {
          channel.unreadCounts = new Map();
        }
        const senderIdStr = req.user._id.toString();
        recipientIds.forEach(uid => {
          if (uid !== senderIdStr) {
            channel.unreadCounts.set(uid, (channel.unreadCounts.get(uid) || 0) + 1);
          }
        });
        channel.markModified('unreadCounts');
        await channel.save();

        const unreadCountsObj = channel.unreadCounts instanceof Map
          ? Object.fromEntries(channel.unreadCounts.entries())
          : (channel.unreadCounts || {});

        if (io) {
          recipientIds.forEach(uid => {
            io.to(`user:${uid}`).emit('channel:updated', {
              channelId: channel.id,
              unreadCounts: unreadCountsObj,
              message: populated
            });
          });
        }
      }
    }

    // Socket.io broadcasting will be handled via req.app.get('io')
    if (io && targetChannelId) {
      io.to(`channel:${targetChannelId}`).emit('message:new', populated);
    }

    // Process mentions and notify via Resend & in-app Activity
    processMentionsAndNotify({
      text: text.trim(),
      sender: populated.sender || req.user,
      contextType: 'teams',
      contextName: `Channel #${channelId}`,
      contextId: channelId,
      messageId: message._id,
      io
    }).catch(err => console.warn('[Mentions Error]', err.message));

    res.status(201).json({ success: true, message: populated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/messages/:id/reaction
// Toggle emoji reaction
router.put('/:id/reaction', protect, async (req, res) => {
  try {
    const { emoji } = req.body;
    if (!emoji) {
      return res.status(400).json({ success: false, message: 'Emoji is required' });
    }

    const message = await Message.findById(req.params.id);
    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    const userId = req.user._id;
    let existingReaction = message.reactions.find(r => r.emoji === emoji);

    if (existingReaction) {
      const uIndex = existingReaction.users.findIndex(u => u.toString() === userId.toString());
      if (uIndex > -1) {
        // Remove reaction
        existingReaction.users.splice(uIndex, 1);
        if (existingReaction.users.length === 0) {
          message.reactions = message.reactions.filter(r => r.emoji !== emoji);
        }
      } else {
        // Add reaction
        existingReaction.users.push(userId);
      }
    } else {
      message.reactions.push({
        emoji,
        users: [userId]
      });
    }

    await message.save();

    const populated = await Message.findById(message._id)
      .populate('sender', 'name email title department avatar color role')
      .populate('reactions.users', 'name');

    const io = req.app.get('io');
    if (io) {
      if (message.channelId) {
        io.to(`channel:${message.channelId}`).emit('message:updated', populated);
      }
      if (message.chatId) {
        io.to(`chat:${message.chatId}`).emit('chat:message:updated', { chatId: message.chatId, message: populated });
      }
    }

    res.json({ success: true, message: populated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   DELETE /api/messages/:id
router.delete('/:id', protect, async (req, res) => {
  try {
    const message = await Message.findById(req.params.id);
    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    if (message.sender.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this message' });
    }

    const channelId = message.channelId;
    await Message.deleteMany({ parentMessageId: message._id });
    await message.deleteOne();

    const io = req.app.get('io');
    if (io && channelId) {
      io.to(`channel:${channelId}`).emit('message:deleted', { messageId: req.params.id });
    }

    res.json({ success: true, message: 'Message deleted' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
