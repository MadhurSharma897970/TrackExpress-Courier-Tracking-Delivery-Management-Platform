/**
 * TrackExpress — Courier Tracking & Delivery Management Platform
 * ----------------------------------------------------------------
 * Single-file backend: Express + MongoDB (Mongoose) + JWT auth + Socket.io
 *
 * Connects to a LOCAL MongoDB instance — the exact same database you can
 * open and browse in MongoDB Compass at: mongodb://127.0.0.1:27017/trackexpress
 *
 * Run:
 *   1. npm install
 *   2. copy .env.example -> .env  (edit values if you like)
 *   3. make sure MongoDB is running locally (mongod), or point MONGO_URI
 *      at a MongoDB Atlas cluster
 *   4. npm start
 *   5. open http://localhost:5000
 */

require('dotenv').config();

const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/trackexpress';
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

/* ======================================================================
   APP + SOCKET.IO SETUP
   ====================================================================== */

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Make io accessible inside route handlers via req.io
app.use((req, res, next) => {
  req.io = io;
  next();
});

io.on('connection', (socket) => {
  // Clients join a room per tracking id to receive live updates for that
  // specific shipment, and/or a room per user id for "my shipments" updates.
  socket.on('joinTracking', (trackingId) => {
    if (trackingId) socket.join(`track:${trackingId}`);
  });
  socket.on('joinUser', (userId) => {
    if (userId) socket.join(`user:${userId}`);
  });
});

/* ======================================================================
   DATABASE MODELS
   ====================================================================== */

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, minlength: 6, select: false },
    role: { type: String, enum: ['admin', 'delivery', 'customer'], default: 'customer' },
    phone: { type: String, default: '' },
    address: { type: String, default: '' },
    vehicle: { type: String, default: '' }, // for delivery personnel
    isActive: { type: Boolean, default: true },
    avatarColor: { type: String, default: () => randomColor() },
  },
  { timestamps: true }
);

userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = function (candidate) {
  return bcrypt.compare(candidate, this.password);
};

userSchema.methods.toSafeObject = function () {
  const obj = this.toObject();
  delete obj.password;
  return obj;
};

const User = mongoose.model('User', userSchema);

const STATUS_STEPS = [
  'Order Placed',
  'Picked Up',
  'In Transit',
  'Out for Delivery',
  'Delivered',
];

const shipmentSchema = new mongoose.Schema(
  {
    trackingId: { type: String, required: true, unique: true, index: true },
    sender: {
      name: { type: String, required: true },
      phone: { type: String, required: true },
      address: { type: String, required: true },
    },
    receiver: {
      name: { type: String, required: true },
      phone: { type: String, required: true },
      address: { type: String, required: true },
    },
    packageType: { type: String, default: 'Parcel' },
    weightKg: { type: Number, default: 1 },
    priority: { type: String, enum: ['Standard', 'Express', 'Same-Day'], default: 'Standard' },
    codAmount: { type: Number, default: 0 }, // cash on delivery amount, 0 = prepaid
    status: { type: String, enum: [...STATUS_STEPS, 'Cancelled'], default: 'Order Placed' },
    currentLocation: { type: String, default: 'Origin Hub' },
    estimatedDelivery: { type: Date },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    statusHistory: [
      {
        status: { type: String, required: true },
        location: { type: String, default: '' },
        note: { type: String, default: '' },
        timestamp: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

const Shipment = mongoose.model('Shipment', shipmentSchema);

function randomColor() {
  const colors = ['#F2A93B', '#1B7A72', '#C6482B', '#3D6BB3', '#8B5FBF', '#3F9142'];
  return colors[Math.floor(Math.random() * colors.length)];
}

function generateTrackingId() {
  const ts = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).toUpperCase().slice(2, 6);
  return `TRX-${ts}${rand}`;
}

/* ======================================================================
   AUTH MIDDLEWARE
   ====================================================================== */

function signToken(user) {
  return jwt.sign({ id: user._id, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

async function protect(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.split(' ')[1] : null;
    if (!token) return res.status(401).json({ message: 'Not authenticated. Please log in.' });

    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ message: 'Session invalid. Please log in again.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Session expired or invalid. Please log in again.' });
  }
}

function restrictTo(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'You do not have permission to do this.' });
    }
    next();
  };
}

/* ======================================================================
   AUTH ROUTES
   ====================================================================== */

const router = express.Router();

router.post('/auth/register', async (req, res) => {
  try {
    const { name, email, password, role, phone, address, vehicle } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email and password are required.' });
    }
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) return res.status(400).json({ message: 'An account with this email already exists.' });

    // Public self-registration only allows "customer" or "delivery" — never "admin"
    const safeRole = role === 'delivery' ? 'delivery' : 'customer';

    const user = await User.create({ name, email, password, role: safeRole, phone, address, vehicle });
    const token = signToken(user);
    res.status(201).json({ token, user: user.toSafeObject() });
  } catch (err) {
    res.status(500).json({ message: 'Registration failed.', error: err.message });
  }
});

router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ message: 'Email and password are required.' });

    const user = await User.findOne({ email: email.toLowerCase() }).select('+password');
    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ message: 'Incorrect email or password.' });
    }
    if (!user.isActive) return res.status(403).json({ message: 'This account has been deactivated.' });

    const token = signToken(user);
    res.json({ token, user: user.toSafeObject() });
  } catch (err) {
    res.status(500).json({ message: 'Login failed.', error: err.message });
  }
});

router.get('/auth/me', protect, (req, res) => {
  res.json({ user: req.user.toSafeObject() });
});

/* ======================================================================
   USER ROUTES (admin only, mostly for managing delivery personnel)
   ====================================================================== */

router.get('/users', protect, restrictTo('admin'), async (req, res) => {
  const { role } = req.query;
  const filter = role ? { role } : {};
  const users = await User.find(filter).sort({ createdAt: -1 });
  res.json({ users: users.map((u) => u.toSafeObject()) });
});

router.post('/users', protect, restrictTo('admin'), async (req, res) => {
  try {
    const { name, email, password, role, phone, address, vehicle } = req.body;
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) return res.status(400).json({ message: 'An account with this email already exists.' });
    const user = await User.create({ name, email, password, role, phone, address, vehicle });
    res.status(201).json({ user: user.toSafeObject() });
  } catch (err) {
    res.status(500).json({ message: 'Could not create user.', error: err.message });
  }
});

router.patch('/users/:id', protect, restrictTo('admin'), async (req, res) => {
  try {
    const { name, phone, address, vehicle, isActive, role } = req.body;
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { name, phone, address, vehicle, isActive, role },
      { new: true, runValidators: true }
    );
    if (!user) return res.status(404).json({ message: 'User not found.' });
    res.json({ user: user.toSafeObject() });
  } catch (err) {
    res.status(500).json({ message: 'Could not update user.', error: err.message });
  }
});

router.delete('/users/:id', protect, restrictTo('admin'), async (req, res) => {
  const user = await User.findByIdAndDelete(req.params.id);
  if (!user) return res.status(404).json({ message: 'User not found.' });
  res.json({ message: 'User removed.' });
});

/* ======================================================================
   SHIPMENT ROUTES
   ====================================================================== */

// Public tracking — no auth required, this is the "customer facing" lookup
router.get('/shipments/track/:trackingId', async (req, res) => {
  const shipment = await Shipment.findOne({ trackingId: req.params.trackingId.toUpperCase() })
    .populate('assignedTo', 'name phone vehicle');
  if (!shipment) return res.status(404).json({ message: 'No shipment found with that tracking ID.' });
  res.json({ shipment });
});

// List shipments — scoped by role
router.get('/shipments', protect, async (req, res) => {
  const { status, q } = req.query;
  let filter = {};

  if (req.user.role === 'customer') filter.createdBy = req.user._id;
  if (req.user.role === 'delivery') filter.assignedTo = req.user._id;
  // admin sees everything

  if (status) filter.status = status;
  if (q) {
    filter.$or = [
      { trackingId: new RegExp(q, 'i') },
      { 'sender.name': new RegExp(q, 'i') },
      { 'receiver.name': new RegExp(q, 'i') },
    ];
  }

  const shipments = await Shipment.find(filter)
    .populate('assignedTo', 'name phone vehicle')
    .populate('createdBy', 'name email')
    .sort({ createdAt: -1 });

  res.json({ shipments });
});

router.get('/shipments/:id', protect, async (req, res) => {
  const shipment = await Shipment.findById(req.params.id)
    .populate('assignedTo', 'name phone vehicle')
    .populate('createdBy', 'name email');
  if (!shipment) return res.status(404).json({ message: 'Shipment not found.' });
  res.json({ shipment });
});

// Create shipment — admin or customer (customer books a pickup)
router.post('/shipments', protect, restrictTo('admin', 'customer'), async (req, res) => {
  try {
    const { sender, receiver, packageType, weightKg, priority, codAmount, estimatedDelivery } = req.body;
    if (!sender?.name || !receiver?.name) {
      return res.status(400).json({ message: 'Sender and receiver details are required.' });
    }

    let trackingId = generateTrackingId();
    // extremely unlikely collision, but guard anyway
    while (await Shipment.findOne({ trackingId })) trackingId = generateTrackingId();

    const shipment = await Shipment.create({
      trackingId,
      sender,
      receiver,
      packageType,
      weightKg,
      priority,
      codAmount,
      estimatedDelivery,
      createdBy: req.user._id,
      statusHistory: [{ status: 'Order Placed', location: 'Origin Hub', note: 'Shipment booked.' }],
    });

    res.status(201).json({ shipment });
  } catch (err) {
    res.status(500).json({ message: 'Could not create shipment.', error: err.message });
  }
});

// Assign delivery personnel — admin only
router.patch('/shipments/:id/assign', protect, restrictTo('admin'), async (req, res) => {
  try {
    const { deliveryPersonId } = req.body;
    const person = await User.findOne({ _id: deliveryPersonId, role: 'delivery' });
    if (!person) return res.status(404).json({ message: 'Delivery person not found.' });

    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) return res.status(404).json({ message: 'Shipment not found.' });

    shipment.assignedTo = person._id;
    if (shipment.status === 'Order Placed') {
      shipment.status = 'Picked Up';
      shipment.statusHistory.push({
        status: 'Picked Up',
        location: shipment.currentLocation,
        note: `Assigned to ${person.name}`,
      });
    } else {
      shipment.statusHistory.push({
        status: shipment.status,
        location: shipment.currentLocation,
        note: `Reassigned to ${person.name}`,
      });
    }
    await shipment.save();
    await shipment.populate('assignedTo', 'name phone vehicle');

    req.io.to(`track:${shipment.trackingId}`).emit('shipmentUpdated', shipment);
    req.io.to(`user:${person._id}`).emit('shipmentAssigned', shipment);
    req.io.to(`user:${shipment.createdBy}`).emit('shipmentUpdated', shipment);

    res.json({ shipment });
  } catch (err) {
    res.status(500).json({ message: 'Could not assign delivery person.', error: err.message });
  }
});

// Update status — admin or the assigned delivery person
router.patch('/shipments/:id/status', protect, restrictTo('admin', 'delivery'), async (req, res) => {
  try {
    const { status, location, note } = req.body;
    if (!STATUS_STEPS.includes(status) && status !== 'Cancelled') {
      return res.status(400).json({ message: 'Invalid status value.' });
    }

    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) return res.status(404).json({ message: 'Shipment not found.' });

    if (req.user.role === 'delivery' && String(shipment.assignedTo) !== String(req.user._id)) {
      return res.status(403).json({ message: 'This shipment is not assigned to you.' });
    }

    shipment.status = status;
    if (location) shipment.currentLocation = location;
    shipment.statusHistory.push({ status, location: location || shipment.currentLocation, note: note || '' });
    await shipment.save();
    await shipment.populate('assignedTo', 'name phone vehicle');

    req.io.to(`track:${shipment.trackingId}`).emit('shipmentUpdated', shipment);
    req.io.to(`user:${shipment.createdBy}`).emit('shipmentUpdated', shipment);
    if (shipment.assignedTo) req.io.to(`user:${shipment.assignedTo._id}`).emit('shipmentUpdated', shipment);

    res.json({ shipment });
  } catch (err) {
    res.status(500).json({ message: 'Could not update status.', error: err.message });
  }
});

router.delete('/shipments/:id', protect, restrictTo('admin'), async (req, res) => {
  const shipment = await Shipment.findByIdAndDelete(req.params.id);
  if (!shipment) return res.status(404).json({ message: 'Shipment not found.' });
  req.io.emit('shipmentDeleted', { id: shipment._id });
  res.json({ message: 'Shipment removed.' });
});

/* ======================================================================
   DASHBOARD STATS
   ====================================================================== */

router.get('/stats/dashboard', protect, async (req, res) => {
  let baseFilter = {};
  if (req.user.role === 'customer') baseFilter.createdBy = req.user._id;
  if (req.user.role === 'delivery') baseFilter.assignedTo = req.user._id;

  const [total, delivered, inTransit, pending, cancelled] = await Promise.all([
    Shipment.countDocuments(baseFilter),
    Shipment.countDocuments({ ...baseFilter, status: 'Delivered' }),
    Shipment.countDocuments({ ...baseFilter, status: { $in: ['In Transit', 'Out for Delivery'] } }),
    Shipment.countDocuments({ ...baseFilter, status: { $in: ['Order Placed', 'Picked Up'] } }),
    Shipment.countDocuments({ ...baseFilter, status: 'Cancelled' }),
  ]);

  let deliveryPersonnelCount = null;
  if (req.user.role === 'admin') {
    deliveryPersonnelCount = await User.countDocuments({ role: 'delivery' });
  }

  const recent = await Shipment.find(baseFilter)
    .populate('assignedTo', 'name')
    .sort({ createdAt: -1 })
    .limit(6);

  res.json({ total, delivered, inTransit, pending, cancelled, deliveryPersonnelCount, recent });
});

app.use('/api', router);

// Fallback to index.html for any non-API route (simple SPA support).
// Uses app.use (no path pattern) instead of app.get('*', ...) so this
// works whether npm installed Express 4 or Express 5.
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ======================================================================
   STARTUP
   ====================================================================== */

async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || 'admin@trackexpress.com').toLowerCase();
  const existing = await User.findOne({ email });
  if (existing) return;
  await User.create({
    name: process.env.ADMIN_NAME || 'System Admin',
    email,
    password: process.env.ADMIN_PASSWORD || 'Admin@123',
    role: 'admin',
  });
  console.log(`Seeded default admin account -> ${email} / ${process.env.ADMIN_PASSWORD || 'Admin@123'}`);
}

async function start() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log(`Connected to MongoDB at ${MONGO_URI}`);
    await seedAdmin();
    server.listen(PORT, () => console.log(`TrackExpress server running on http://localhost:${PORT}`));
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

start();