import express from 'express';
import { Message } from '../models/Message.js';
import { Chat } from '../models/Chat.js';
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
          const replyActivity = await Activity.create({
            userId: parent.sender,
            actor: req.user._id,
            type: 'reply',
            title: `${req.user.name} replied to your post`,
            body: text.substring(0, 100),
            link: { app: 'teams', targetId: channelId || parent.channelId, subId: parentMessageId.toString() }
          });
          const ioRef = req.app.get('io');
          if (ioRef) {
            const populatedAct = await Activity.findById(replyActivity._id)
              .populate('actor', 'name email title department avatar color');
            ioRef.to(`user:${parent.sender}`).emit('activity:new', populatedAct || replyActivity);
          }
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

// @route   PUT /api/messages/:id
// Edit own message text (and optional subject for channel posts)
router.put('/:id', protect, async (req, res) => {
  try {
    const { text, subject } = req.body;
    if (!text || !text.trim()) {
      return res.status(400).json({ success: false, message: 'Message text is required' });
    }

    const message = await Message.findById(req.params.id);
    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    if (message.sender.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to edit this message' });
    }

    message.text = text.trim();
    if (subject !== undefined) {
      message.subject = String(subject).trim();
    }
    message.edited = true;
    message.editedAt = new Date();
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

        // Update chat lastMessage if this was the latest message
        const latest = await Message.findOne({ chatId: message.chatId }).sort({ createdAt: -1 });
        if (latest && latest._id.toString() === message._id.toString()) {
          const chat = await Chat.findById(message.chatId);
          if (chat) {
            chat.lastMessage = {
              text: message.text,
              sender: message.sender,
              timestamp: message.createdAt
            };
            await chat.save();
            const unreadCountsObj = chat.unreadCounts instanceof Map
              ? Object.fromEntries(chat.unreadCounts.entries())
              : (chat.unreadCounts || {});
            chat.participants.forEach(pId => {
              io.to(`user:${pId}`).emit('chat:updated', {
                chatId: chat._id,
                lastMessage: chat.lastMessage,
                unreadCounts: unreadCountsObj
              });
            });
          }
        }
      }
    }

    res.json({ success: true, message: populated });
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
    const userIdStr = userId.toString();
    const alreadyHadSameEmoji = Boolean(
      message.reactions.find(
        r => r.emoji === emoji && r.users.some(u => u.toString() === userIdStr)
      )
    );

    // One reaction per user per message: remove user from ALL existing reactions first
    message.reactions = message.reactions
      .map(r => {
        r.users = r.users.filter(u => u.toString() !== userIdStr);
        return r;
      })
      .filter(r => r.users.length > 0);

    // If user clicked a new emoji (not toggling off the same one), save only this latest emoji
    if (!alreadyHadSameEmoji) {
      const targetReaction = message.reactions.find(r => r.emoji === emoji);
      if (targetReaction) {
        targetReaction.users.push(userId);
      } else {
        message.reactions.push({
          emoji,
          users: [userId]
        });
      }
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
    const chatId = message.chatId;
    const parentMessageId = message.parentMessageId;

    await Message.deleteMany({ parentMessageId: message._id });
    await message.deleteOne();

    // Decrement parent replyCount if deleting a thread reply
    if (parentMessageId) {
      await Message.findByIdAndUpdate(parentMessageId, { $inc: { replyCount: -1 } });
    }

    const io = req.app.get('io');
    if (io && channelId) {
      io.to(`channel:${channelId}`).emit('message:deleted', {
        messageId: req.params.id,
        channelId,
        parentMessageId: parentMessageId ? parentMessageId.toString() : null
      });
    }

    if (chatId) {
      const latest = await Message.findOne({ chatId }).sort({ createdAt: -1 });
      const chat = await Chat.findById(chatId);
      if (chat) {
        chat.lastMessage = latest
          ? { text: latest.text, sender: latest.sender, timestamp: latest.createdAt }
          : { text: '', sender: null, timestamp: chat.updatedAt };
        await chat.save();
      }

      if (io) {
        const deletePayload = {
          chatId,
          messageId: req.params.id,
          lastMessage: chat?.lastMessage || null
        };
        io.to(`chat:${chatId}`).emit('chat:message:deleted', deletePayload);
        if (chat) {
          const unreadCountsObj = chat.unreadCounts instanceof Map
            ? Object.fromEntries(chat.unreadCounts.entries())
            : (chat.unreadCounts || {});
          chat.participants.forEach(pId => {
            io.to(`user:${pId}`).emit('chat:message:deleted', deletePayload);
            io.to(`user:${pId}`).emit('chat:updated', {
              chatId: chat._id,
              lastMessage: chat.lastMessage,
              unreadCounts: unreadCountsObj
            });
          });
        }
      }
    }

    res.json({ success: true, message: 'Message deleted' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
