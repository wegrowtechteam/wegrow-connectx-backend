import mongoose from 'mongoose';

const channelSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
    unique: true
  },
  brandId: {
    type: String,
    required: true,
    enum: ['wegrow', 'skillcampus', 'bschool']
  },
  name: {
    type: String,
    required: true
  },
  topic: {
    type: String,
    default: ''
  },
  isAnnounce: {
    type: Boolean,
    default: false
  },
  isPrivate: {
    type: Boolean,
    default: false
  },
  members: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  unreadCounts: {
    type: Map,
    of: Number,
    default: {}
  }
}, {
  timestamps: true
});

export const Channel = mongoose.model('Channel', channelSchema);
