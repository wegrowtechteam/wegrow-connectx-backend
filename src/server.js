import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { connectDB } from './config/db.js';
import { setupSocket } from './socket/socketHandler.js';

import authRoutes from './routes/auth.routes.js';
import usersRoutes from './routes/users.routes.js';
import brandsRoutes from './routes/brands.routes.js';
import channelsRoutes from './routes/channels.routes.js';
import messagesRoutes from './routes/messages.routes.js';
import chatsRoutes from './routes/chats.routes.js';
import calendarRoutes from './routes/calendar.routes.js';
import filesRoutes from './routes/files.routes.js';
import activityRoutes from './routes/activity.routes.js';
import adminRoutes from './routes/admin.routes.js';

dotenv.config();

const app = express();
const server = http.createServer(app);

// Setup Socket.io
const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

// Attach io to express app so routes can broadcast events
app.set('io', io);
setupSocket(io);

// Middleware
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Static uploads folder
const uploadDir = path.join(process.cwd(), 'uploads');
app.use('/uploads', express.static(uploadDir));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/brands', brandsRoutes);
app.use('/api/channels', channelsRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/chats', chatsRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/files', filesRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/admin', adminRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    app: 'WeGrow ConnectX Backend',
    timestamp: new Date().toISOString()
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('[Server Error]', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

import { Brand } from './models/Brand.js';
import { Channel } from './models/Channel.js';
import { User } from './models/User.js';

const initConnectX = async () => {
  try {
    // Reset stale online presence left behind by previous server shutdowns/restarts (preserve preferredStatus)
    await User.updateMany(
      { status: { $ne: 'offline' } },
      { $set: { status: 'offline' } }
    );
    console.log('[ConnectX] Reset stale presence statuses to offline on startup');

    const brandCount = await Brand.countDocuments();
    if (brandCount === 0) {
      await Brand.insertMany([
        { id: 'wegrow', name: 'WeGrow', short: 'WG', color: '#2F7D4F', description: 'Unified ecosystem, enterprise management and cross-brand platform' },
        { id: 'skillcampus', name: 'SkillCampus', short: 'SC', color: '#3A47C4', description: 'Technical upskilling, industry bootcamps and student career enablement' },
        { id: 'bschool', name: 'BSchool', short: 'BS', color: '#8E2C3C', description: 'Executive management, leadership excellence and business education' }
      ]);
      console.log('[ConnectX] Initialized default Brands');
    }

    const channelCount = await Channel.countDocuments();
    if (channelCount === 0) {
      const allUsers = await User.find({}).select('_id');
      const memberIds = allUsers.map(u => u._id);
      const admin = await User.findOne({ role: { $in: ['admin', 'ADMIN', 'MD', 'GM'] } }) || allUsers[0];
      const adminId = admin ? admin._id : null;

      await Channel.insertMany([
        { id: 'wegrow-announcements', brandId: 'wegrow', name: 'announcements', topic: 'Official WeGrow updates, policy announcements and company-wide news', isAnnounce: true, createdBy: adminId, members: memberIds },
        { id: 'wegrow-general', brandId: 'wegrow', name: 'general', topic: 'Team updates, discussions and cross-branch collaboration', createdBy: adminId, members: memberIds },
        { id: 'bschool-announcements', brandId: 'bschool', name: 'announcements', topic: 'B-School Sivakasi 3.0 academic schedules, executive notices and workshops', isAnnounce: true, createdBy: adminId, members: memberIds },
        { id: 'bschool-general', brandId: 'bschool', name: 'general', topic: 'B-School faculty and staff coordination', createdBy: adminId, members: memberIds },
        { id: 'skillcampus-announcements', brandId: 'skillcampus', name: 'announcements', topic: 'SkillCampus Sivakasi 1.0 & Srivilliputhur 2.0 announcements and drives', isAnnounce: true, createdBy: adminId, members: memberIds },
        { id: 'skillcampus-general', brandId: 'skillcampus', name: 'general', topic: 'Trainer coordination, classroom logistics and student projects', createdBy: adminId, members: memberIds }
      ]);
      console.log('[ConnectX] Initialized default Channels');
    }
  } catch (err) {
    console.error('[ConnectX Init Error]', err.message);
  }
};

const PORT = process.env.PORT || 5000;

// Connect to DB and Start Server
connectDB().then(async () => {
  await initConnectX();
  server.listen(PORT, () => {
    console.log(`=========================================`);
    console.log(`🚀 WeGrow ConnectX Backend running on port ${PORT}`);
    console.log(`🔗 API Base: http://localhost:${PORT}/api`);
    console.log(`📡 Socket.io ready for real-time events`);
    console.log(`=========================================`);
  });
});
