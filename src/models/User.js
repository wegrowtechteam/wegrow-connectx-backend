import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  password: {
    type: String,
    required: true
  },
  title: {
    type: String,
    default: 'Team Member'
  },
  designation: {
    type: String,
    default: ''
  },
  department: {
    type: String,
    default: 'General'
  },
  empId: {
    type: String,
    default: ''
  },
  employeeId: {
    type: String,
    default: ''
  },
  brands: {
    type: [String],
    default: ['wegrow']
  },
  role: {
    type: String,
    default: 'EMPLOYEE'
  },
  phone: {
    type: String,
    default: ''
  },
  branch: {
    type: String,
    default: ''
  },
  baseSalary: {
    type: Number,
    default: 0
  },
  dateOfJoining: {
    type: mongoose.Schema.Types.Mixed,
    default: ''
  },
  staffRole: {
    type: String,
    default: 'EMPLOYEE'
  },
  color: {
    type: String,
    default: '#5B5FC7'
  },
  avatar: {
    type: String,
    default: ''
  },
  avatarUrl: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    default: 'offline'
  },
  preferredStatus: {
    type: String,
    default: 'available'
  },
  statusMessage: {
    type: String,
    default: ''
  },
  lastActive: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true,
  strict: false
});

userSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  if (this.password && !this.password.startsWith('$2')) {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
  }
  next();
});

userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.toSafeObject = function() {
  const obj = this.toObject();
  delete obj.password;
  delete obj.refreshToken;
  delete obj.resetPasswordToken;
  delete obj.resetPasswordExpires;
  delete obj.bankDetails;

  // Fallbacks for ConnectX UI compatibility
  if (!obj.title && obj.designation) obj.title = obj.designation;
  if (!obj.empId && obj.employeeId) obj.empId = obj.employeeId;
  if (!obj.avatar && obj.avatarUrl) obj.avatar = obj.avatarUrl;

  // Compute normalized role for admin guards
  const r = (obj.role || '').toUpperCase();
  if (r === 'ADMIN' || r === 'MD' || r === 'GM' || obj.role === 'admin') {
    obj.role = 'admin';
    obj.isAdmin = true;
  } else {
    obj.role = 'member';
    obj.isAdmin = false;
  }

  return obj;
};

export const User = mongoose.model('User', userSchema);
