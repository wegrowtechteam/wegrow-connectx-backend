import express from 'express';
import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
import { protect } from '../middleware/auth.js';

const router = express.Router();

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET || 'wegrow_connectx_super_secret_jwt_key_2026', {
    expiresIn: '30d'
  });
};

// @route   POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password' });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    // Respect persisted preferredStatus (e.g. Appear Offline / Busy / DND / Away)
    const validStatuses = ['available', 'busy', 'dnd', 'brb', 'away', 'offline'];
    if (user.preferredStatus && validStatuses.includes(user.preferredStatus)) {
      user.status = user.preferredStatus;
    } else {
      user.status = 'available';
      user.preferredStatus = 'available';
    }
    user.lastActive = new Date();
    await user.save();

    const token = generateToken(user._id);

    res.json({
      success: true,
      token,
      user: user.toSafeObject()
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { name, email, password, title, department, empId, brands } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email and password are required' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Email already registered' });
    }

    const user = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password,
      title: title || 'Team Member',
      department: department || 'General',
      empId: empId || `WG-${Math.floor(1000 + Math.random() * 9000)}`,
      brands: brands && brands.length ? brands : ['wegrow'],
      role: cleanEmail === 'admin@wegrow.in' ? 'admin' : 'member'
    });

    const token = generateToken(user._id);

    res.status(201).json({
      success: true,
      token,
      user: user.toSafeObject()
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/auth/me
router.get('/me', protect, async (req, res) => {
  res.json({
    success: true,
    user: req.user.toSafeObject()
  });
});

// @route   POST /api/auth/update-password
router.post('/update-password', protect, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters' });
    }

    const isMatch = await req.user.comparePassword(currentPassword);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Incorrect current password' });
    }

    req.user.password = newPassword;
    await req.user.save();

    res.json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/auth/demo-accounts
router.get('/demo-accounts', async (req, res) => {
  try {
    const passwordMap = {
      'admin@wegrow.in': 'Admin@123',
      'ak45ashokkumar@gmail.com': 'WG@Aka5#Rx93',
      'devisudalai2003@gmail.com': 'WG@Dev8!Mx39',
      'lakshmipriya@psr.edu.in': 'WG@Lak5$Rt39',
      'srisaigopi31@gmail.com': '12345678',
      'ajithkumar.bba.anjac@gmail.com': 'WG@Aji4#Qx82',
      'lakshmipriya.srbe@gmail.com': 'WG@Lak4!Qz71',
      'jsmareeswaran47@gmail.com': 'WG@Jsm3$Qn67',
      'muthuselvip04@gmail.com': 'WG@Mut9$Kr26',
      'nandhakumar19052005@gmail.com': 'WG@Nan3!Vz76',
      'pandiselvam.pps@gmail.com': 'selvaoct10',
      'mkrv0617@gmail.com': 'MkRv@0617',
      'kumarrk23dev@gmail.com': 'Raj@2310',
      'www.shiekabdulla78@gmail.com': 'WG@Shi5#Qx72',
      'sgssubhashini@gmail.com': 'WG@Sgs5#Wp84',
      'dr.thavabalan@gmail.com': 'WG@Tha7!Nx58',
      'vijay909232@gmail.com': 'Vijay@2004',
      'euginrahul@gmail.com': 'WG@Eug4#Rx82',
      'geethagurumoorthy93@gmail.com': 'WG@Gee6!Xp58',
      'prabhu1996prabha@gmail.com': 'WG@Pra9#Tk54',
      'sujac1991@gmail.com': 'WG@Suj4!Nx82',
      'umarajofficial@gmail.com': 'WG@Uma8#Lp47',
      'mfvat.vicky@gmail.com': 'WG@Mfv7#Rt42',
      'navenn919@gmail.com': 'WG@Nav6$Qr31'
    };

    const users = await User.find({}).select('-password');
    const enriched = users.map(u => ({
      ...u.toObject(),
      demoPassword: passwordMap[u.email] || 'Vijay@2004'
    }));

    res.json({ success: true, accounts: enriched });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
