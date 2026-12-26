import { User } from '../models/User.js';

// Store connected sockets: userId (string) -> Set of socketIds
const userSockets = new Map();

export const isUserSocketConnected = (userId) => {
  if (!userId) return false;
  const set = userSockets.get(userId.toString());
  return Boolean(set && set.size > 0);
};

export const getConnectedUserIds = () => Array.from(userSockets.keys());

const VALID_STATUSES = new Set(['available', 'busy', 'dnd', 'brb', 'away', 'offline']);

export const setupSocket = (io) => {
  io.on('connection', (socket) => {
    let currentUserId = null;

    // Authenticate / Register connection
    socket.on('auth:register', async ({ userId }) => {
      if (!userId) return;
      const uid = userId.toString();
      currentUserId = uid;
      socket.join(`user:${uid}`);

      if (!userSockets.has(uid)) {
        userSockets.set(uid, new Set());
      }
      userSockets.get(uid).add(socket.id);

      // Update user presence in DB while respecting persisted manual/preferred status (e.g. Appear Offline)
      try {
        const existingUser = await User.findById(uid).select('status preferredStatus statusMessage');
        const savedPreferred = existingUser?.preferredStatus;
        let nextStatus = 'available';

        if (savedPreferred && VALID_STATUSES.has(savedPreferred)) {
          nextStatus = savedPreferred;
        } else if (existingUser?.status && VALID_STATUSES.has(existingUser.status) && existingUser.status !== 'offline') {
          nextStatus = existingUser.status;
        }

        await User.findByIdAndUpdate(uid, { status: nextStatus, lastActive: new Date() });
        io.emit('user:presence', {
          userId: uid,
          status: nextStatus,
          statusMessage: existingUser?.statusMessage || '',
          isOnline: nextStatus !== 'offline'
        });
      } catch (err) {
        console.error('Socket presence update error:', err.message);
      }
    });

    // Join channel room
    socket.on('channel:join', ({ channelId }) => {
      if (channelId) {
        socket.join(`channel:${channelId}`);
      }
    });

    // Leave channel room
    socket.on('channel:leave', ({ channelId }) => {
      if (channelId) {
        socket.leave(`channel:${channelId}`);
      }
    });

    // Join direct/group chat room
    socket.on('chat:join', ({ chatId }) => {
      if (chatId) {
        socket.join(`chat:${chatId}`);
      }
    });

    // Leave chat room
    socket.on('chat:leave', ({ chatId }) => {
      if (chatId) {
        socket.leave(`chat:${chatId}`);
      }
    });

    // Typing start
    socket.on('typing:start', ({ contextType, contextId, user }) => {
      const room = contextType === 'chat' ? `chat:${contextId}` : `channel:${contextId}`;
      socket.to(room).emit('typing:start', { contextType, contextId, user });
    });

    // Typing stop
    socket.on('typing:stop', ({ contextType, contextId, user }) => {
      const room = contextType === 'chat' ? `chat:${contextId}` : `channel:${contextId}`;
      socket.to(room).emit('typing:stop', { contextType, contextId, user });
    });

    // Custom status update (persists preferredStatus so Appear Offline survives restarts)
    socket.on('status:change', async ({ userId, status, statusMessage }) => {
      if (!userId) return;
      const uid = userId.toString();
      const nextStatus = VALID_STATUSES.has(status) ? status : 'available';
      try {
        const update = {
          status: nextStatus,
          preferredStatus: nextStatus,
          lastActive: new Date()
        };
        if (statusMessage !== undefined) {
          update.statusMessage = statusMessage;
        }
        await User.findByIdAndUpdate(uid, update);
        io.emit('user:presence', {
          userId: uid,
          status: nextStatus,
          statusMessage,
          isOnline: isUserSocketConnected(uid) && nextStatus !== 'offline'
        });
      } catch (err) {
        console.error('Status change socket error:', err.message);
      }
    });

    // Direct Calling Events (Teams format)
    socket.on('call:initiate', ({ callId, recipientId, caller, callType, chatId }) => {
      if (!recipientId) return;
      console.log(`[Call] Initiating ${callType} call ${callId} from ${caller?.name} (${currentUserId}) to user:${recipientId}`);
      io.to(`user:${recipientId}`).emit('call:incoming', {
        callId,
        caller,
        callType: callType || 'video',
        chatId
      });
    });

    socket.on('call:accept', ({ callId, to, recipient, acceptType }) => {
      if (!to) return;
      console.log(`[Call] Call ${callId} accepted by ${recipient?.name} for user:${to}`);
      io.to(`user:${to}`).emit('call:accepted', {
        callId,
        recipient,
        acceptType: acceptType || 'video'
      });
    });

    socket.on('call:reject', ({ callId, to, reason }) => {
      if (!to) return;
      console.log(`[Call] Call ${callId} rejected for user:${to}`);
      io.to(`user:${to}`).emit('call:rejected', {
        callId,
        reason: reason || 'declined'
      });
    });

    socket.on('call:end', ({ callId, to, reason, duration }) => {
      if (!to) return;
      console.log(`[Call] Call ${callId} ended for user:${to}`);
      io.to(`user:${to}`).emit('call:ended', {
        callId,
        reason: reason || 'completed',
        duration
      });
    });

    socket.on('call:signal', ({ callId, to, signal }) => {
      if (!to) return;
      io.to(`user:${to}`).emit('call:signal', {
        callId,
        from: currentUserId,
        signal
      });
    });

    // Sync camera/mic toggle state so remote peer hides frozen video frame cleanly
    socket.on('call:media-state', ({ callId, to, isVideoOff, isMuted }) => {
      if (!to) return;
      io.to(`user:${to}`).emit('call:media-state', {
        callId,
        from: currentUserId,
        isVideoOff: Boolean(isVideoOff),
        isMuted: Boolean(isMuted)
      });
    });

    socket.on('call:busy', ({ callId, to }) => {
      if (!to) return;
      io.to(`user:${to}`).emit('call:busy', {
        callId
      });
    });

    // Disconnect
    socket.on('disconnect', async () => {
      if (currentUserId && userSockets.has(currentUserId)) {
        const sockets = userSockets.get(currentUserId);
        sockets.delete(socket.id);

        if (sockets.size === 0) {
          userSockets.delete(currentUserId);
          try {
            // Only update live `status` to offline; preserve `preferredStatus` for next login/open
            await User.findByIdAndUpdate(currentUserId, { status: 'offline', lastActive: new Date() });
            io.emit('user:presence', { userId: currentUserId, status: 'offline', isOnline: false });
          } catch (err) {
            console.error('Socket disconnect presence error:', err.message);
          }
        }
      }
    });
  });
};
