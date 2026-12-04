const express = require('express');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config();
const mongoose = require('mongoose');

// ==========================================
// 1. INITIALIZE APP FIRST
// ==========================================
const app = express();

// ==========================================
// DATABASE CONNECTION (VERCEL OPTIMIZED)
// ==========================================
const MONGODB_URI = (process.env.MONGODB_URI || '').replace(/\/test(?=\/|\?|$)/i, '');
async function connectToDatabase() {
    if (mongoose.connection.readyState === 1) return;
    try {
        console.log("Connecting to MongoDB Atlas...");
        await mongoose.connect(MONGODB_URI, {
            dbName: process.env.MONGODB_DB_NAME || 'clinic',
            serverSelectionTimeoutMS: 5000
        });
        console.log("MongoDB Connected Successfully!");
    } catch (err) {
        console.error("Database connection error:", err);
        throw err;
    }
}

// Middleware to connect before API and Webhook routes
app.use(async (req, res, next) => {
    if (req.path.startsWith('/api') && req.path !== '/api/admin/login') {
        try {
            await connectToDatabase();
        } catch (err) {
            return res.status(500).json({ ok: false, message: 'Database connection failed on server.' });
        }
    } else if (req.path.startsWith('/webhook') && req.method === 'POST') {
        try {
            await connectToDatabase();
        } catch (err) {
            console.error('[Webhook DB Warning]:', err);
        }
    }
    next();
});

// ==========================================
// SERVER & WHATSAPP CONFIGURATION
// ==========================================
const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY || 'change-this-admin-key';
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || 'v25.0';
const WHATSAPP_ENABLED = String(process.env.WHATSAPP_ENABLED || 'false').toLowerCase() === 'true';
const CLINIC_WHATSAPP_NUMBER = process.env.CLINIC_WHATSAPP_NUMBER || '';
const CLINIC_UPI_ID = process.env.CLINIC_UPI_ID || '';
const CLINIC_PHONE = process.env.CLINIC_PHONE || '+91 87659 04948';
const CLINIC_EMAIL = process.env.CLINIC_EMAIL || '';
const CLINIC_PAYMENT_NAME = process.env.CLINIC_PAYMENT_NAME || 'Dr. P. N. Singh';
const WHATSAPP_VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'clinic_verify_token';
const WA_TEMPLATE_REQUEST_RECEIVED = process.env.WHATSAPP_TEMPLATE_REQUEST_RECEIVED || 'appointment_request_received';
const WA_TEMPLATE_CLINIC_NEW_APPOINTMENT = process.env.WHATSAPP_TEMPLATE_CLINIC_ALERT || 'clinic_new_appointment';
const WA_TEMPLATE_LANGUAGE = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';

// ==========================================
// CLINIC SCHEDULE, FEES & 30-MIN CUTOFF RULES
// ==========================================
const CLINIC_FEES = {
    offlineNormal: 400,
    onlineNormal: 500,
    offlineEmergency: 600,
    onlineEmergency: 700
};

const CLINIC_SLOTS = {
    morningToSeven: ['11:00 AM', '12:00 PM', '1:00 PM', '2:00 PM', '3:00 PM', '4:00 PM', '5:00 PM', '6:00 PM'],
    morningToEight: ['11:00 AM', '12:00 PM', '1:00 PM', '2:00 PM', '3:00 PM', '4:00 PM', '5:00 PM', '6:00 PM', '7:00 PM'],
    afternoonToEight: ['3:00 PM', '4:00 PM', '5:00 PM', '6:00 PM', '7:00 PM']
};

const CUTOFF_MINUTES = 30;
const EMERGENCY_TIME_LABEL = 'Priority (24x7 Emergency)';

// ==========================================
// MONGOOSE SCHEMAS & MODELS
// ==========================================
const appointmentSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    appointmentNumber: { type: String, required: true },
    createdAt: { type: String, default: () => new Date().toISOString() },
    updatedAt: String,
    status: { type: String, default: 'new' },
    paymentDone: { type: Boolean, default: false },
    consentSent: { type: Boolean, default: false },
    reminderSent: { type: Boolean, default: false },
    patientNumber: { type: String, default: null },
    name: String,
    phone: String,
    email: String,
    date: String,
    time: String,
    mode: String,
    isEmergency: { type: Boolean, default: false },
    fee: { type: Number, default: 400 },
    concern: String,
    payment: {
        status: { type: String, default: 'unpaid' },
        amount: Number,
        method: String,
        paidAt: String
    }
});

const counterSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    nextAppointmentNumber: { type: Number, default: 0 }
}, { versionKey: false });

const patientCounterSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    date: { type: String, required: true, index: true },
    nextPatientNumber: { type: Number, default: 0 }
}, { versionKey: false });

const messageSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    createdAt: { type: String, default: () => new Date().toISOString() },
    status: { type: String, default: 'new' },
    name: String,
    email: String,
    phone: String,
    message: String
});

const sessionSchema = new mongoose.Schema({
    phone: { type: String, required: true, unique: true },
    step: { type: String, default: 'idle' },
    data: {
        name: String,
        date: String,
        time: String,
        mode: String,
        concern: String,
        lang: { type: String, default: 'en' }
    }
}, { timestamps: true });

sessionSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 300 });

const Appointment = mongoose.models.Appointment || mongoose.model('Appointment', appointmentSchema);
const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
const PatientCounter = mongoose.models.PatientCounter || mongoose.model('PatientCounter', patientCounterSchema);
const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);
const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);

// ==========================================
// MIDDLEWARE
// ==========================================
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// ==========================================
// HELPERS & SMART DATE/SLOT NORMALIZATION
// ==========================================
const clean = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const emailRegex = value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const indianMobile = value => {
    const cleaned = String(value ?? '').replace(/[\s-]/g, '');
    return /^(?:\+91|91)?[6-9]\d{9}$/.test(cleaned);
};

const whatsappPhone = value => {
    const cleaned = String(value ?? '').replace(/\D/g, '');
    if (cleaned.length === 10) return '91' + cleaned;
    if (cleaned.length === 12 && cleaned.startsWith('91')) return cleaned;
    return cleaned;
};

function indiaDateParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date);
    const result = {};
    for (const part of parts) {
        if (part.type !== 'literal') result[part.type] = part.value;
    }
    return result;
}

const todayString = () => {
    const p = indiaDateParts();
    return `${p.year}-${p.month}-${p.day}`;
};

const tomorrowString = () => {
    const [year, month, day] = todayString().split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
};

function indiaNowMinutes() {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(new Date());
    let h = 0, m = 0;
    for (const part of parts) {
        if (part.type === 'hour') h = Number(part.value) % 24;
        if (part.type === 'minute') m = Number(part.value);
    }
    return h * 60 + m;
}

function parseSlotToMinutes(slotStr) {
    const match = String(slotStr || '').match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i);
    if (!match) return -1;
    let h = parseInt(match[1], 10);
    const m = parseInt(match[2] || '0', 10);
    const period = match[3].toUpperCase();
    if (period === 'PM' && h < 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return h * 60 + m;
}

function getBookingMeta(mode, time = '') {
    const isEmergency = /emerg|urgent|priority/i.test(mode || '') || /emerg|urgent|priority/i.test(time || '');
    const isOnline = /online/i.test(mode || '');
    let fee = CLINIC_FEES.offlineNormal;
    if (isOnline && isEmergency) fee = CLINIC_FEES.onlineEmergency;
    else if (!isOnline && isEmergency) fee = CLINIC_FEES.offlineEmergency;
    else if (isOnline && !isEmergency) fee = CLINIC_FEES.onlineNormal;
    return { isEmergency, isOnline, fee };
}

function getAvailableSlotsForDate(mode, dateStr) {
    const { isEmergency, isOnline } = getBookingMeta(mode);
    if (isEmergency) return { closedDay: false, slots: [EMERGENCY_TIME_LABEL] };

    const dayOfWeek = new Date(`${dateStr}T12:00:00+05:30`).getDay(); // 0=Sun..6=Sat
    let slots = [];

    if (isOnline) {
        // Wed(3), Sat(6), Sun(0): 11 AM - 8 PM | Mon, Tue, Thu, Fri: 3 PM - 8 PM
        slots = (dayOfWeek === 0 || dayOfWeek === 3 || dayOfWeek === 6)
            ? CLINIC_SLOTS.morningToEight.slice()
            : CLINIC_SLOTS.afternoonToEight.slice();
    } else {
        // Offline: Sat(6) 3 PM - 8 PM | Sun(0) 11 AM - 7 PM | Mon-Fri Closed
        if (dayOfWeek === 6) slots = CLINIC_SLOTS.afternoonToEight.slice();
        else if (dayOfWeek === 0) slots = CLINIC_SLOTS.morningToSeven.slice();
        else return { closedDay: true, slots: [] };
    }

    // Apply 30-Minute Cutoff if booking for today
    if (dateStr === todayString()) {
        const nowMin = indiaNowMinutes();
        slots = slots.filter(s => (parseSlotToMinutes(s) - nowMin) > CUTOFF_MINUTES);
    }

    return { closedDay: false, slots };
}

const isValidISODate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
           date.getUTCMonth() === month - 1 &&
           date.getUTCDate() === day;
};

function normalizeDate(text) {
    const cleaned = String(text || '').trim();
    const currentToday = todayString();
    const [currYear, currMonth, currDay] = currentToday.split('-').map(Number);

    if (/^(today|aaj|आज)$/i.test(cleaned)) return currentToday;
    if (/^(tomorrow|kal|कल)$/i.test(cleaned)) return tomorrowString();

    if (/^\d{1,2}$/.test(cleaned)) {
        let dayNum = Number(cleaned);
        let m = currMonth;
        let y = currYear;
        if (dayNum < currDay) {
            m += 1;
            if (m > 12) { m = 1; y += 1; }
        }
        const candidateDate = `${y}-${String(m).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
        if (isValidISODate(candidateDate) && candidateDate >= currentToday) return candidateDate;
    }

    let digitsOnly = cleaned.replace(/\D/g, '');
    if (digitsOnly.length === 8) {
        let d = digitsOnly.substring(0, 2);
        let m = digitsOnly.substring(2, 4);
        let y = digitsOnly.substring(4, 8);
        let candidateDate = `${y}-${m}-${d}`;
        if (isValidISODate(candidateDate)) return candidateDate;
    }

    const parts = cleaned.replace(/[\/\s.-]/g, '-').split('-').filter(Boolean);
    if (parts.length === 2) {
        let [p1, p2] = parts.map(Number);
        let y = currYear;
        let candidateDate = `${y}-${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`;
        if (isValidISODate(candidateDate) && candidateDate >= currentToday) return candidateDate;
        candidateDate = `${y}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
        if (isValidISODate(candidateDate) && candidateDate >= currentToday) return candidateDate;
    }

    if (parts.length === 3) {
        let [p1, p2, p3] = parts;
        let y, m, d;
        if (p1.length === 4) { y = p1; m = p2; d = p3; }
        else if (p3.length === 4) { d = p1; m = p2; y = p3; }
        else if (p1.length === 2 && p3.length === 2) { d = p1; m = p2; y = '20' + p3; }

        if (y && m && d) {
            const formatted = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
            if (isValidISODate(formatted)) return formatted;
        }
    }
    return null;
}

const formatDate = value => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return String(value || '');
    const [, year, month, day] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12));
    if (Number.isNaN(date.getTime())) return String(value || '');
    return date.toLocaleDateString('en-IN', {
        day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata'
    });
};

// ==========================================
// DUPLICATE APPOINTMENT CHECKER
// ==========================================
async function findActiveAppointmentByPhone(rawPhone) {
    const digits = String(rawPhone ?? '').replace(/\D/g, '').slice(-10);
    if (digits.length !== 10) return null;
    return Appointment.findOne({
        phone: { $regex: `${digits}$` },
        date: { $gte: todayString() },
        status: { $in: ['new', 'accepted'] }
    }).lean();
}

// ==========================================
// NUMBER GENERATORS
// ==========================================
async function generateAppointmentNumber() {
    const counter = await Counter.findOneAndUpdate(
        { _id: 'appointment_sequence' },
        { $inc: { nextAppointmentNumber: 1 } },
        { upsert: true, returnDocument: 'after' }
    ).lean();
    const num = Number(counter?.nextAppointmentNumber);
    if (!Number.isInteger(num) || num < 1) throw new Error('Appointment number generation failed.');
    return String(num).padStart(7, '0');
}

async function generatePatientNumber() {
    const date = todayString();
    const counter = await PatientCounter.findOneAndUpdate(
        { _id: `patient_${date}` },
        { $setOnInsert: { date }, $inc: { nextPatientNumber: 1 } },
        { upsert: true, returnDocument: 'after' }
    ).lean();
    const num = Number(counter?.nextPatientNumber);
    if (!Number.isInteger(num) || num < 1) throw new Error('Patient number generation failed.');
    return String(num).padStart(2, '0');
}

// ==========================================
// WHATSAPP API FUNCTIONS
// ==========================================
const whatsappConfigured = () => {
    return WHATSAPP_ENABLED && Boolean(WHATSAPP_ACCESS_TOKEN) && Boolean(WHATSAPP_PHONE_NUMBER_ID);
};

async function sendWhatsAppTemplate(phone, templateName, parameters) {
    if (!WHATSAPP_ENABLED || !WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return { ok: false, skipped: true };
    const recipient = whatsappPhone(phone);
    if (!recipient || recipient.length < 10) return { ok: false, reason: 'Invalid phone number.' };
    const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const body = {
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'template',
        template: {
            name: templateName,
            language: { code: WA_TEMPLATE_LANGUAGE },
            components: [{
                type: 'body',
                parameters: parameters.map(value => ({
                    type: 'text',
                    text: String(value || 'Not provided').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim() || 'Not provided'
                }))
            }]
        }
    };
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        const data = await response.json();
        if (!response.ok) {
            console.error('[WhatsApp] API error:', JSON.stringify(data, null, 2));
            return { ok: false, status: response.status, error: data };
        }
        return { ok: true, data };
    } catch (error) {
        console.error('[WhatsApp] Network error:', error);
        return { ok: false, error: error.message };
    }
}

async function sendWhatsAppText(phone, messageText) {
    if (!WHATSAPP_ENABLED || !WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return { ok: false, skipped: true };
    const recipient = whatsappPhone(phone);
    if (!recipient) return { ok: false, reason: 'Invalid phone' };
    const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const body = {
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'text',
        text: { body: messageText }
    };
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        const data = await response.json();
        return { ok: response.ok, data };
    } catch (error) {
        return { ok: false, error: error.message };
    }
}

async function sendWhatsAppInteractive(phone, messageBody, buttons) {
    if (!WHATSAPP_ENABLED || !WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return { ok: false, skipped: true };
    const recipient = whatsappPhone(phone);
    if (!recipient) return { ok: false, reason: 'Invalid phone' };
    const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const body = {
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'interactive',
        interactive: {
            type: 'button',
            body: { text: messageBody },
            action: {
                buttons: buttons.map((btn, index) => ({
                    type: 'reply',
                    reply: { id: `btn_${index}_${Date.now()}`, title: btn.substring(0, 20) }
                }))
            }
        }
    };
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        const data = await response.json();
        return { ok: response.ok, data };
    } catch (error) {
        return { ok: false, error: error.message };
    }
}

async function sendAppointmentRequestReceived(appointment) {
    return sendWhatsAppTemplate(appointment.phone, WA_TEMPLATE_REQUEST_RECEIVED, [
        appointment.name,
        formatDate(appointment.date),
        appointment.time,
        appointment.mode
    ]);
}

async function sendClinicNewAppointment(appointment) {
    if (!CLINIC_WHATSAPP_NUMBER) return { ok: false, reason: 'Clinic WhatsApp number missing.' };
    return sendWhatsAppTemplate(CLINIC_WHATSAPP_NUMBER, WA_TEMPLATE_CLINIC_NEW_APPOINTMENT, [
        appointment.name,
        appointment.phone,
        formatDate(appointment.date),
        appointment.time,
        appointment.mode,
        appointment.concern || 'Not provided'
    ]);
}

async function sendAppointmentAccepted(appointment) {
    const templateResult = await sendWhatsAppTemplate(appointment.phone, 'appointment_accepted', [
        appointment.name,
        appointment.patientNumber,
        formatDate(appointment.date),
        appointment.time,
        appointment.mode
    ]);
    const assistantMessage = `Hello Sir/Ma'am, I am your clinic's virtual assistant here to help guide you. Your appointment request has been accepted! Thank you for booking with Dr. P. N. Singh's clinic. Here is your confirmed patient number: *#${appointment.patientNumber}*.`;
    const buttons = ['View Details', 'Clinic Location', 'FAQs'];
    await sendWhatsAppInteractive(appointment.phone, assistantMessage, buttons);
    return templateResult;
}

async function sendAppointmentCancelled(appointment) {
    const templateResult = await sendWhatsAppTemplate(appointment.phone, 'appointment_cancelled', [
        appointment.name,
        formatDate(appointment.date),
        appointment.time
    ]);
    const cancelMessage = 'We are sorry to see your appointment had to be cancelled. If you need assistance or wish to plan for another day, please feel free to reach out to us.';
    const buttons = ['Book Online', 'Contact Clinic', 'FAQs'];
    await sendWhatsAppInteractive(appointment.phone, cancelMessage, buttons);
    return templateResult;
}

// ==========================================
// PUBLIC ROUTES
// ==========================================
app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        service: 'Dr. P. N. Singh Clinic',
        time: new Date().toISOString(),
        whatsapp: whatsappConfigured() ? 'configured' : 'not configured'
    });
});

app.get('/api/clinic', (req, res) => {
    res.json({
        doctor: 'Dr. P. N. Singh',
        specialty: 'Neuropsychiatrist',
        tagline: 'Better Mental Health, Better Quality of Life.',
        consultationFee: CLINIC_FEES.offlineNormal,
        fees: CLINIC_FEES,
        address: 'C-190, Bilandpur New Colony, Near Platinum MRI, Gorakhpur, Uttar Pradesh',
        phone: CLINIC_PHONE,
        email: CLINIC_EMAIL,
        whatsapp: CLINIC_WHATSAPP_NUMBER,
        upiId: CLINIC_UPI_ID,
        paymentName: CLINIC_PAYMENT_NAME
    });
});

app.get('/api/reviews', (req, res) => res.json([]));

app.post('/api/appointments', async (req, res) => {
    const b = req.body || {};
    const name = clean(b.name, 100);
    const phone = clean(b.phone, 30);
    const mail = clean(b.email, 120);
    let date = clean(b.date, 10);
    let time = clean(b.time, 40);
    const mode = clean(b.mode, 40);
    const concern = clean(b.concern, 500);

    if (!name || !phone || !date || !time || !mode) {
        return res.status(400).json({ ok: false, message: 'Please complete name, phone, date, time and consultation mode.' });
    }
    if (!indianMobile(phone)) {
        return res.status(400).json({ ok: false, message: 'Please enter a valid 10-digit Indian mobile number.' });
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(date)) {
        const [d, m, y] = date.split('/');
        date = `${y}-${m}-${d}`;
    }
    if (!isValidISODate(date)) {
        return res.status(400).json({ ok: false, message: 'Please choose a valid date.' });
    }
    if (date < todayString()) {
        return res.status(400).json({ ok: false, message: 'Please choose today or a future date.' });
    }
    if (!emailRegex(mail)) {
        return res.status(400).json({ ok: false, message: 'Please enter a valid email address.' });
    }

    const { isEmergency, fee } = getBookingMeta(mode, time);

    const emergencyMode = /emerg|urgent|priority/i.test(mode);
    if (!emergencyMode && date <= todayString()) {
        return res.status(400).json({
            ok: false,
            message: 'Regular appointments must be booked for tomorrow or later. For a same-day consultation, please choose Emergency.'
        });
    }

    if (isEmergency) {
        time = EMERGENCY_TIME_LABEL;
    } else {
        const { closedDay, slots } = getAvailableSlotsForDate(mode, date);
        if (closedDay) {
            return res.status(400).json({
                ok: false,
                message: 'In-clinic visits are only available on Saturday (3–8 PM) and Sunday (11 AM–7 PM). Please choose Sat/Sun, or select Online / Emergency.'
            });
        }
        if (!slots.length) {
            return res.status(400).json({
                ok: false,
                message: 'No slots remain for today (booking closes 30 minutes before each slot). Please select a future date or choose Emergency.'
            });
        }
        if (!slots.includes(time)) {
            return res.status(400).json({
                ok: false,
                message: `Selected time slot is unavailable or closed (30-min cutoff). Available slots: ${slots.join(', ')}`
            });
        }
    }

    // Website Duplicate Check
    const existingAppt = await findActiveAppointmentByPhone(phone);
    if (existingAppt) {
        return res.status(409).json({
            ok: false,
            message: `An active appointment is already booked with this mobile number for ${formatDate(existingAppt.date)} at ${existingAppt.time}.`
        });
    }

    const appointmentNumber = await generateAppointmentNumber();
    const appointment = {
        id: crypto.randomUUID(),
        appointmentNumber,
        createdAt: new Date().toISOString(),
        status: 'new',
        paymentDone: false,
        consentSent: false,
        reminderSent: false,
        patientNumber: null,
        name,
        phone,
        email: mail,
        date,
        time,
        mode,
        isEmergency,
        fee,
        concern,
        payment: { status: 'unpaid', amount: null, method: null, paidAt: null }
    };

    await Appointment.create(appointment);
    const whatsappResult = await sendAppointmentRequestReceived(appointment);
    const clinicWhatsappResult = await sendClinicNewAppointment(appointment);

    res.status(201).json({
        ok: true,
        message: isEmergency
            ? 'Your emergency request has been received. Dr. P. N. Singh will contact you within 1 hour or as soon as possible.'
            : 'Your appointment request has been received. The clinic will confirm the appointment.',
        appointmentId: appointment.id,
        appointmentNumber: appointment.appointmentNumber,
        fee,
        whatsapp: {
            patient: whatsappResult.ok ? 'sent' : 'failed',
            clinic: clinicWhatsappResult.ok ? 'sent' : 'failed'
        }
    });
});

app.post('/api/contact', async (req, res) => {
    const b = req.body || {};
    const name = clean(b.name, 100);
    const mail = clean(b.email, 120);
    const phone = clean(b.phone, 30);
    const message = clean(b.message, 1500);

    if (!name || (!mail && !phone) || !message) {
        return res.status(400).json({ ok: false, message: 'Please provide your name, one contact method and your message.' });
    }
    if (!emailRegex(mail)) {
        return res.status(400).json({ ok: false, message: 'Please enter a valid email address.' });
    }

    const contactMessage = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        status: 'new',
        name,
        email: mail,
        phone,
        message
    };
    await Message.create(contactMessage);
    res.status(201).json({ ok: true, message: 'Your message has been received. The clinic will get back to you.' });
});

// ==========================================
// ADMIN AUTHENTICATION & ROUTES
// ==========================================
function admin(req, res, next) {
    const key = req.get('x-admin-key') || req.query.key;
    if (key !== ADMIN_KEY) return res.status(401).json({ ok: false, message: 'Unauthorized.' });
    next();
}

app.post('/api/admin/login', (req, res) => {
    const { key } = req.body || {};
    if (key === ADMIN_KEY) {
        return res.json({ ok: true, success: true, token: 'authenticated' });
    }
    return res.status(401).json({ ok: false, success: false, error: 'Invalid admin key' });
});

app.post('/api/admin/clear-all', admin, async (req, res) => {
    try {
        const [appointments, messages] = await Promise.all([
            Appointment.deleteMany({}),
            Message.deleteMany({}),
            Counter.updateOne(
                { _id: 'appointment_sequence' },
                { $set: { nextAppointmentNumber: 0 } },
                { upsert: true }
            )
        ]);
        res.json({
            ok: true,
            deletedAppointments: appointments.deletedCount || 0,
            deletedContacts: messages.deletedCount || 0,
            message: 'Appointments, contacts, and appointment numbering have been reset.'
        });
    } catch (err) {
        res.status(500).json({ ok: false, message: 'Could not clear clinic test data.' });
    }
});

app.get('/api/admin/appointments', admin, async (req, res) => {
    try {
        const { date, status } = req.query;
        let query = {};
        if (date) {
            query.date = date;
        } else {
            // Pichhle 30 din se lekar aage ke sabhi appointments load karega (Care & Follow-up ke liye)
            const past = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const p = indiaDateParts(past);
            query.date = { $gte: `${p.year}-${p.month}-${p.day}` };
        }
        if (status) query.status = status;

        const appointments = await Appointment.find(query).sort({ date: -1, time: 1, createdAt: -1 });
        res.json({ ok: true, appointments });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.patch('/api/admin/appointments/:id', admin, async (req, res) => {
    const appointment = await Appointment.findOne({ id: req.params.id });
    if (!appointment) return res.status(404).json({ ok: false, message: 'Appointment not found.' });

    const progressFields = ['paymentDone', 'consentSent', 'reminderSent']
        .filter(field => Object.prototype.hasOwnProperty.call(req.body || {}, field));
    if (progressFields.length) {
        if (progressFields.length !== 1 || req.body[progressFields[0]] !== true) {
            return res.status(400).json({ ok: false, message: 'Appointment steps can only be completed one at a time.' });
        }
        if (appointment.status !== 'accepted') {
            return res.status(400).json({ ok: false, message: 'Accept the appointment before completing its steps.' });
        }

        const step = progressFields[0];
        const isOnline = /online/i.test(appointment.mode || '');
        if (step === 'paymentDone') {
            if (!isOnline) return res.status(400).json({ ok: false, message: 'Payment is a required workflow step for Online appointments only.' });
            appointment.paymentDone = true;
            appointment.payment = {
                status: 'paid',
                amount: appointment.fee || getBookingMeta(appointment.mode).fee,
                method: 'upi',
                paidAt: new Date().toISOString()
            };
        } else if (step === 'consentSent') {
            if (isOnline && !appointment.paymentDone && appointment.payment?.status !== 'paid') {
                return res.status(400).json({ ok: false, message: 'Complete Payment step first.' });
            }
            appointment.consentSent = true;
        } else {
            if (isOnline && !appointment.paymentDone && appointment.payment?.status !== 'paid') {
                return res.status(400).json({ ok: false, message: 'Complete Payment step first.' });
            }
            if (!appointment.consentSent) {
                return res.status(400).json({ ok: false, message: 'Complete Consent Form step first.' });
            }
            appointment.reminderSent = true;
        }

        appointment.updatedAt = new Date().toISOString();
        await appointment.save();
        return res.json({ ok: true, appointment, message: 'Appointment step saved.' });
    }

    const status = clean(req.body?.status, 30);
    if (!['new', 'accepted', 'completed', 'cancelled'].includes(status)) {
        return res.status(400).json({ ok: false, message: 'Invalid appointment status.' });
    }
    if (appointment.status === status) {
        return res.json({ ok: true, appointment, message: 'Status already set.' });
    }

    if (status === 'accepted') {
        if (appointment.status !== 'new') {
            return res.status(400).json({ ok: false, message: 'Only a new appointment can be accepted.' });
        }
        const patientNumber = appointment.patientNumber || await generatePatientNumber();
        const updated = await Appointment.findOneAndUpdate(
            { id: appointment.id, status: 'new', patientNumber: null },
            {
                $set: {
                    patientNumber,
                    status: 'accepted',
                    updatedAt: new Date().toISOString(),
                    payment: appointment.payment || { status: 'unpaid', amount: null, method: null, paidAt: null }
                }
            },
            { returnDocument: 'after' }
        );
        if (!updated) {
            return res.status(409).json({ ok: false, message: 'This appointment was already updated. Please refresh the dashboard.' });
        }
        const whatsappResult = await sendAppointmentAccepted(updated);
        return res.json({ ok: true, appointment: updated, whatsapp: whatsappResult.ok ? 'sent' : 'failed' });
    }

    if (status === 'cancelled') {
        appointment.status = 'cancelled';
        appointment.updatedAt = new Date().toISOString();
        await appointment.save();
        const whatsappResult = await sendAppointmentCancelled(appointment);
        return res.json({ ok: true, appointment, whatsapp: whatsappResult.ok ? 'sent' : 'failed' });
    }

    if (status === 'completed') {
        if (!appointment.patientNumber) return res.status(400).json({ ok: false, message: 'Patient number missing.' });
        if (!appointment.payment || appointment.payment.status !== 'paid') {
            return res.status(400).json({ ok: false, message: 'Payment must be marked as paid.' });
        }
        appointment.status = 'completed';
        appointment.updatedAt = new Date().toISOString();
        await appointment.save();
        return res.json({ ok: true, appointment, whatsapp: 'not_required' });
    }

    if (status === 'new') {
        appointment.status = 'new';
        appointment.updatedAt = new Date().toISOString();
        await appointment.save();
        return res.json({ ok: true, appointment, whatsapp: 'not_required' });
    }
});

app.patch('/api/admin/appointments/:id/payment', admin, async (req, res) => {
    const appointment = await Appointment.findOne({ id: req.params.id });
    if (!appointment) return res.status(404).json({ ok: false, message: 'Appointment not found.' });
    if (appointment.status !== 'accepted') return res.status(400).json({ ok: false, message: 'Appointment must be accepted.' });

    const amount = Number(req.body?.amount);
    const method = clean(req.body?.method, 20).toLowerCase();

    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ ok: false, message: 'Invalid payment amount.' });
    if (!['cash', 'upi'].includes(method)) return res.status(400).json({ ok: false, message: 'Select Cash or UPI.' });

    appointment.payment = { status: 'paid', amount, method, paidAt: new Date().toISOString() };
    if (/online/i.test(appointment.mode || '')) appointment.paymentDone = true;
    appointment.updatedAt = new Date().toISOString();
    await appointment.save();
    res.json({ ok: true, appointment, message: 'Payment marked as paid.' });
});

app.get('/api/admin/payment-info', admin, (req, res) => {
    res.json({ ok: true, upiId: CLINIC_UPI_ID, paymentName: CLINIC_PAYMENT_NAME });
});

app.get('/api/admin/messages', admin, async (req, res) => {
    const messages = await Message.find().sort({ createdAt: -1 });
    res.json({ ok: true, messages });
});

// ==========================================
// WHATSAPP BILINGUAL BOT DICTIONARY & WEBHOOK
// ==========================================
const i18n = {
    en: {
        greeting: `Hello! I am Dr. P. N. Singh Clinic's virtual assistant. How can we assist you today?`,
        btnBook: 'Book Appointment',
        btnLocation: 'Clinic Location',
        btnFees: 'Fees & Timings',
        locationText: `📍 *Clinic Location*\n\nDr. P. N. Singh Clinic\nC-190, Bilandpur New Colony, Near Platinum MRI, Gorakhpur, Uttar Pradesh.\n\n🗺️ *Google Maps:* https://maps.google.com/?q=Bilandpur+Gorakhpur`,
        feeText: `💵 *Fees & Consultation Timings*\n\n👨‍⚕️ *Doctor:* Dr. P. N. Singh (Neuropsychiatrist)\n\n🏥 *In-clinic — ₹400*\n• Saturday: 3:00 PM – 8:00 PM\n• Sunday: 11:00 AM – 7:00 PM\n• Mon–Fri: Closed\n\n💻 *Online — ₹500*\n• Mon, Tue, Thu, Fri: 3:00 PM – 8:00 PM\n• Wed, Sat, Sun: 11:00 AM – 8:00 PM\n\n🚨 *24x7 Emergency (Priority)*\n• In-clinic Emergency: ₹600\n• Online Emergency: ₹700\n\n⏰ _Note: Slot booking closes 30 mins before slot start._`,
        askName: `📅 *WhatsApp Appointment Booking*\n\nLet's get you scheduled! First, please reply with your *Full Name*:`,
        askMode: (name) => `Thank you, *${name}*! Please choose your consultation mode (reply *1*, *2*, *3*, or *4*):\n\n1️⃣ *In-clinic* — ₹400\n2️⃣ *Online* — ₹500\n3️⃣ *In-clinic Emergency (24x7)* — ₹600\n4️⃣ *Online Emergency (24x7)* — ₹700`,
        askDate: (mode) => `Got it (*${mode}*). 📅\n\nRegular appointments are available from *tomorrow onward* because the daily schedule closes the night before. Please enter a date from tomorrow onward (e.g., *Tomorrow* or *DD/MM/YYYY*). For a same-day consultation, choose an Emergency mode.`,
        askTime: (slots) => `⏰ Please choose an available time slot (reply with the *number* or *time*):\n\n${slots.map((s, idx) => `${idx + 1}. *${s}*`).join('\n')}`,
        askConcern: `Almost done! Do you have any specific health concern or symptoms to share?\n\n*(Type your concern or simply type *Skip* to bypass)*`,
        confirm: (appt) => `✅ *Appointment Request Submitted Successfully!*\n\n• *Date:* ${formatDate(appt.date)}\n• *Time:* ${appt.time}\n• *Mode:* ${appt.mode}\n• *Fee:* ₹${appt.fee}\n\n${appt.isEmergency ? '🚨 *Priority Care:* Dr. P. N. Singh will contact you within *1 hour or as soon as possible*.' : 'The clinic will confirm your appointment shortly. You will receive your confirmed patient token number here soon!'}\n\n💬 *Direct Clinic WhatsApp:* If you need urgent assistance or don't hear back, message the clinic directly here: https://wa.me/918765904948`
    },
    hi: {
        greeting: `नमस्ते! मैं डॉ. पी. एन. सिंह क्लीनिक का वर्चुअल असिस्टेंट हूँ। आज हम आपकी कैसे मदद कर सकते हैं?`,
        btnBook: 'अपॉइंटमेंट बुक',
        btnLocation: 'क्लीनिक का पता',
        btnFees: 'फीस और समय',
        locationText: `📍 *क्लीनिक का पता*\n\nडॉ. पी. एन. सिंह क्लीनिक\nसी-190, बिलंदपुर न्यू कॉलोनी, प्लैटिनम एमआरआई के पास, गोरखपुर, उत्तर प्रदेश।\n\n🗺️ *गूगल मैप्स:* https://maps.google.com/?q=Bilandpur+Gorakhpur`,
        feeText: `💵 *फीस और परामर्श का समय*\n\n👨‍⚕️ *डॉक्टर:* डॉ. पी. एन. सिंह (न्यूरोसाइकियाट्रिस्ट)\n\n🏥 *क्लीनिक — ₹400*\n• शनिवार: दोपहर 3:00 – रात 8:00 बजे\n• रविवार: सुबह 11:00 – शाम 7:00 बजे\n• सोम–शुक्र: बंद\n\n💻 *ऑनलाइन — ₹500*\n• सोम, मंगल, गुरु, शुक्र: दोपहर 3:00 – रात 8:00 बजे\n• बुध, शनि, रवि: सुबह 11:00 – रात 8:00 बजे\n\n🚨 *24x7 इमरजेंसी (प्राथमिकता)*\n• क्लीनिक इमरजेंसी: ₹600\n• ऑनलाइन इमरजेंसी: ₹700\n\n⏰ _नोट: स्लॉट शुरू होने से 30 मिनट पहले बुकिंग बंद हो जाती है।_`,
        askName: `📅 *व्हाट्सएप अपॉइंटमेंट बुकिंग*\n\nचलिए आपका अपॉइंटमेंट तय करते हैं! सबसे पहले, कृपया अपना *पूरा नाम* लिखकर भेजें:`,
        askMode: (name) => `धन्यवाद, *${name}*! कृपया परामर्श का माध्यम चुनें (*1*, *2*, *3*, या *4* लिखकर भेजें):\n\n1️⃣ *क्लीनिक* — ₹400\n2️⃣ *ऑनलाइन* — ₹500\n3️⃣ *क्लीनिक इमरजेंसी (24x7)* — ₹600\n4️⃣ *ऑनलाइन इमरजेंसी (24x7)* — ₹700`,
        askDate: (mode) => `समझ गया (*${mode}*)। 📅\n\nनियमित अपॉइंटमेंट *कल या उसके बाद* के लिए उपलब्ध हैं, क्योंकि रोज़ का शेड्यूल पिछली रात बंद हो जाता है। कृपया कल या उसके बाद की तारीख दर्ज करें (जैसे *कल* या *DD/MM/YYYY*)। आज ही परामर्श के लिए Emergency विकल्प चुनें।`,
        askTime: (slots) => `⏰ कृपया उपलब्ध समय चुनें (*नंबर* या *समय* लिखकर भेजें):\n\n${slots.map((s, idx) => `${idx + 1}. *${s}*`).join('\n')}`,
        askConcern: `लगभग पूरा हो गया! क्या आपको अपनी किसी समस्या के बारे में बताना है?\n\n*(अपनी समस्या लिखें या इसे छोड़ने के लिए *Skip* लिखें)*`,
        confirm: (appt) => `✅ *अपॉइंटमेंट का अनुरोध सफलतापूर्वक हो गया!*\n\n• *तारीख:* ${formatDate(appt.date)}\n• *समय:* ${appt.time}\n• *माध्यम:* ${appt.mode}\n• *शुल्क:* ₹${appt.fee}\n\n${appt.isEmergency ? '🚨 *प्राथमिकता:* डॉ. पी. एन. सिंह आपसे *1 घंटे के अंदर या जितनी जल्दी हो सके* संपर्क करेंगे।' : 'क्लीनिक जल्द ही आपके अपॉइंटमेंट की पुष्टि करेगा और आपको यहाँ टोकन नंबर भेज दिया जाएगा!'}\n\n💬 *क्लीनिक का सीधा WhatsApp:* अगर आपको तुरंत बात करनी हो या कोई सहायता चाहिए, तो सीधे क्लीनिक के WhatsApp पर मैसेज करें: https://wa.me/918765904948`
    }
};

app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode && token) {
        if (mode === 'subscribe' && token === WHATSAPP_VERIFY_TOKEN) {
            console.log('[Webhook] Verified successfully!');
            return res.status(200).send(challenge);
        }
        return res.sendStatus(403);
    }
    return res.sendStatus(400);
});

app.post('/webhook', async (req, res) => {
    try {
        const body = req.body;
        if (body.object === 'whatsapp_business_account') {
            for (const entry of body.entry || []) {
                for (const change of entry.changes || []) {
                    const value = change.value;
                    if (value && value.messages && value.messages.length > 0) {
                        const message = value.messages[0];
                        const senderPhone = message.from;
                        let session = await Session.findOne({ phone: senderPhone });
                        if (!session) {
                            session = await Session.create({ phone: senderPhone, step: 'idle', data: { lang: 'en' } });
                        }
                        if (!session.data) session.data = {};
                        const lang = session.data.lang || 'en';

                        // 1. Handle interactive button clicks
                        if (message.type === 'interactive' && message.interactive?.button_reply) {
                            const btnTitle = message.interactive.button_reply.title || '';
                            if (btnTitle === 'English' || btnTitle === 'हिंदी') {
                                const chosenLang = btnTitle === 'English' ? 'en' : 'hi';
                                session.data.lang = chosenLang;
                                session.step = 'idle';
                                await session.save();
                                await sendWhatsAppInteractive(senderPhone, i18n[chosenLang].greeting, [
                                    i18n[chosenLang].btnBook,
                                    i18n[chosenLang].btnLocation,
                                    i18n[chosenLang].btnFees
                                ]);
                            }
                            else if (btnTitle.includes('Location') || btnTitle.includes('पता') || btnTitle.includes('FAQs')) {
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].locationText);
                            }
                            else if (btnTitle.includes('Fees') || btnTitle.includes('फीस') || btnTitle.includes('Timings')) {
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].feeText);
                            }
                            else if (btnTitle.includes('Book') || btnTitle.includes('अपॉइंटमेंट') || btnTitle.includes('Pre-book')) {
                                const existingAppt = await findActiveAppointmentByPhone(senderPhone);
                                if (existingAppt) {
                                    const dupMsg = lang === 'hi'
                                        ? `⚠️ *अपॉइंटमेंट पहले से बुक है!*\n\nआपके इस नंबर से *${formatDate(existingAppt.date)}* को *${existingAppt.time}* के लिए पहले से एक अपॉइंटमेंट दर्ज है।\n\nएक मोबाइल नंबर से एक समय में एक ही अपॉइंटमेंट बुक किया जा सकता है।`
                                        : `⚠️ *Appointment Already Booked!*\n\nYou already have an active appointment linked to this number for *${formatDate(existingAppt.date)}* at *${existingAppt.time}*.\n\nOnly one active appointment is allowed per mobile number.`;
                                    await sendWhatsAppText(senderPhone, dupMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                session.step = 'awaiting_name';
                                session.data.name = '';
                                session.data.date = '';
                                session.data.time = '';
                                session.data.mode = '';
                                session.data.concern = '';
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].askName);
                            }
                        }
                        // 2. Handle Text Inputs
                        else if (message.type === 'text') {
                            const userText = message.text.body.trim();
                            const isGreeting = ['hi', 'hii', 'hello', 'hey', 'नमस्ते'].includes(userText.toLowerCase());

                            if (isGreeting || session.step === 'idle') {
                                session.step = 'awaiting_language';
                                await session.save();
                                const langPrompt = `Welcome to Dr. P. N. Singh's Clinic!\n\nPlease choose your preferred language / कृपया अपनी पसंदीदा भाषा चुनें:`;
                                await sendWhatsAppInteractive(senderPhone, langPrompt, ['English', 'हिंदी']);
                            }
                            else if (session.step === 'awaiting_name') {
                                session.data.name = clean(userText, 100);
                                session.step = 'awaiting_mode';
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].askMode(session.data.name));
                            }
                            else if (session.step === 'awaiting_mode') {
                                const t = userText.toLowerCase();
                                let selectedMode = '';

                                if (t === '1' || (t.includes('clinic') && !t.includes('emerg')) || (t.includes('क्लीनिक') && !t.includes('इमरजेंसी'))) {
                                    selectedMode = 'In-clinic';
                                } else if (t === '2' || (t.includes('online') && !t.includes('emerg')) || (t.includes('ऑनलाइन') && !t.includes('इमरजेंसी'))) {
                                    selectedMode = 'Online';
                                } else if (t === '3' || (t.includes('clinic') && t.includes('emerg')) || (t.includes('क्लीनिक') && t.includes('इमरजेंसी'))) {
                                    selectedMode = 'In-clinic (Emergency)';
                                } else if (t === '4' || (t.includes('online') && t.includes('emerg')) || (t.includes('ऑनलाइन') && t.includes('इमरजेंसी')) || t.includes('emerg') || t.includes('इमरजेंसी')) {
                                    selectedMode = 'Online (Emergency)';
                                }

                                if (!selectedMode) {
                                    const errMsg = lang === 'hi'
                                        ? `❌ कृपया सही विकल्प चुनने के लिए केवल *1*, *2*, *3*, या *4* लिखकर भेजें।`
                                        : `❌ Please reply with *1*, *2*, *3*, or *4* to select your consultation mode.`;
                                    await sendWhatsAppText(senderPhone, errMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                session.data.mode = selectedMode;
                                const { isEmergency } = getBookingMeta(selectedMode);

                                if (isEmergency) {
                                    // 24x7 Emergency bypasses date/time selection
                                    session.data.date = todayString();
                                    session.data.time = EMERGENCY_TIME_LABEL;
                                    session.step = 'awaiting_concern';
                                    await session.save();
                                    const emergNote = lang === 'hi'
                                        ? `🚨 *24x7 इमरजेंसी प्राथमिकता (${selectedMode})* चुनी गई है। डॉक्टर आपसे *1 घंटे के अंदर या जितनी जल्दी हो सके* संपर्क करेंगे।\n\n${i18n.hi.askConcern}`
                                        : `🚨 *24x7 Emergency Priority (${selectedMode})* selected. Doctor will contact you *within 1 hour or as soon as possible*.\n\n${i18n.en.askConcern}`;
                                    await sendWhatsAppText(senderPhone, emergNote);
                                } else {
                                    session.step = 'awaiting_date';
                                    await session.save();
                                    await sendWhatsAppText(senderPhone, i18n[lang].askDate(selectedMode));
                                }
                            }
                            else if (session.step === 'awaiting_date') {
                                const parsedDate = normalizeDate(userText);
                                const currToday = todayString();

                                const { isEmergency } = getBookingMeta(session.data.mode);
                                if (!parsedDate || parsedDate < currToday || (!isEmergency && parsedDate <= currToday)) {
                                    const errPrompt = lang === 'hi'
                                        ? (!isEmergency && parsedDate === currToday
                                            ? `नियमित अपॉइंटमेंट के लिए कृपया कल या उसके बाद की तारीख चुनें। आज ही परामर्श के लिए Emergency विकल्प चुनें:`
                                            : `❌ तारीख गलत है या बीत चुकी है। कृपया कल या उसके बाद की कोई वैध तारीख दर्ज करें:`)
                                        : (!isEmergency && parsedDate === currToday
                                            ? `Regular appointments must be booked for tomorrow or later. For a same-day consultation, choose an Emergency mode:`
                                            : `❌ The date is invalid or has passed. Please enter a valid date from tomorrow onward:`);
                                    await sendWhatsAppText(senderPhone, errPrompt);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                const { closedDay, slots } = getAvailableSlotsForDate(session.data.mode, parsedDate);
                                if (closedDay) {
                                    const closedMsg = lang === 'hi'
                                        ? `⚠️ *क्लीनिक इस दिन बंद रहता है।* ऑफलाइन परामर्श केवल *शनिवार (3–8 PM)* और *रविवार (11 AM–7 PM)* को उपलब्ध है। कृपया शनिवार या रविवार की तारीख दर्ज करें:`
                                        : `⚠️ *Clinic is closed on this day.* In-clinic visits are available only on *Saturday (3–8 PM)* and *Sunday (11 AM–7 PM)*. Please enter a Saturday or Sunday date:`;
                                    await sendWhatsAppText(senderPhone, closedMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                if (!slots.length) {
                                    const cutoffMsg = lang === 'hi'
                                        ? `⏰ *आज के सभी स्लॉट बंद हो चुके हैं* (स्लॉट शुरू होने से 30 मिनट पहले बुकिंग बंद हो जाती है)। कृपया कल या किसी अगली तारीख को चुनें:`
                                        : `⏰ *All slots for today have closed* (30-minute cutoff before slot start). Please enter tomorrow's or a future date:`;
                                    await sendWhatsAppText(senderPhone, cutoffMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                session.data.date = parsedDate;
                                session.step = 'awaiting_time';
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].askTime(slots));
                            }
                            else if (session.step === 'awaiting_time') {
                                const { slots } = getAvailableSlotsForDate(session.data.mode, session.data.date);
                                if (!slots.length) {
                                    session.step = 'awaiting_date';
                                    await session.save();
                                    const retryDateMsg = lang === 'hi'
                                        ? `⏰ इस तारीख के सभी स्लॉट अब बंद हो चुके हैं। कृपया कोई अगली तारीख दर्ज करें:`
                                        : `⏰ All slots for that date have now closed. Please enter a future date:`;
                                    await sendWhatsAppText(senderPhone, retryDateMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                let chosenSlot = null;
                                const trimmed = userText.trim();
                                const numIdx = Number(trimmed);
                                if (Number.isInteger(numIdx) && numIdx >= 1 && numIdx <= slots.length) {
                                    chosenSlot = slots[numIdx - 1];
                                } else {
                                    const normalizedInput = trimmed.toUpperCase().replace(/\s+/g, ' ');
                                    chosenSlot = slots.find(s =>
                                        s.toUpperCase() === normalizedInput ||
                                        s.toUpperCase().replace(':00 ', ' ') === normalizedInput ||
                                        s.toUpperCase().replace(':00 ', '') === normalizedInput.replace(/\s+/g, '')
                                    ) || null;
                                }

                                if (!chosenSlot) {
                                    const badTimeMsg = lang === 'hi'
                                        ? `❌ कृपया नीचे दी गई सूची में से सही *नंबर* (जैसे 1, 2) या *समय* चुनें:\n\n${slots.map((s, idx) => `${idx + 1}. *${s}*`).join('\n')}`
                                        : `❌ Please pick a valid *number* (e.g., 1, 2) or *time* from the list below:\n\n${slots.map((s, idx) => `${idx + 1}. *${s}*`).join('\n')}`;
                                    await sendWhatsAppText(senderPhone, badTimeMsg);
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                session.data.time = chosenSlot;
                                session.step = 'awaiting_concern';
                                await session.save();
                                await sendWhatsAppText(senderPhone, i18n[lang].askConcern);
                            }
                            else if (session.step === 'awaiting_concern') {
                                const rawConcern = clean(userText, 500);
                                session.data.concern = (rawConcern.toLowerCase() === 'none' || rawConcern.toLowerCase() === 'skip') ? '' : rawConcern;

                                const { isEmergency: isEmergencyBooking } = getBookingMeta(session.data.mode, session.data.time);
                                if (!isEmergencyBooking && session.data.date <= todayString()) {
                                    session.step = 'awaiting_date';
                                    await session.save();
                                    await sendWhatsAppText(senderPhone, i18n[lang].askDate(session.data.mode));
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                // SECOND SAFETY CHECK (Before saving to DB)
                                const finalCheckAppt = await findActiveAppointmentByPhone(senderPhone);
                                if (finalCheckAppt) {
                                    const dupMsg = lang === 'hi'
                                        ? `⚠️ *अपॉइंटमेंट पहले से बुक है!*\n\nआपके इस नंबर से *${formatDate(finalCheckAppt.date)}* को पहले से एक अपॉइंटमेंट दर्ज है।`
                                        : `⚠️ *Appointment Already Booked!*\n\nYou already have an active appointment linked to this number for *${formatDate(finalCheckAppt.date)}*.`;
                                    await sendWhatsAppText(senderPhone, dupMsg);
                                    session.step = 'idle';
                                    await session.save();
                                    return res.status(200).send('EVENT_RECEIVED');
                                }

                                session.step = 'idle';
                                await session.save();

                                const { isEmergency, fee } = getBookingMeta(session.data.mode, session.data.time);
                                const appointmentNumber = await generateAppointmentNumber();
                                const formattedPhone = whatsappPhone(senderPhone);
                                const appointment = {
                                    id: crypto.randomUUID(),
                                    appointmentNumber,
                                    createdAt: new Date().toISOString(),
                                    status: 'new',
                                    patientNumber: null,
                                    name: session.data.name,
                                    phone: formattedPhone,
                                    email: '',
                                    date: session.data.date,
                                    time: session.data.time,
                                    mode: session.data.mode,
                                    isEmergency,
                                    fee,
                                    concern: session.data.concern,
                                    payment: { status: 'unpaid', amount: null, method: null, paidAt: null }
                                };
                                await Appointment.create(appointment);
                                await sendAppointmentRequestReceived(appointment);
                                await sendClinicNewAppointment(appointment);
                                await sendWhatsAppText(senderPhone, i18n[lang].confirm(appointment));
                            }
                        }
                    }
                }
            }
        }
        return res.status(200).send('EVENT_RECEIVED');
    } catch (error) {
        console.error('[Webhook Error]:', error);
        return res.sendStatus(500);
    }
});

// ==========================================
// API ERROR HANDLER & SERVER START
// ==========================================
app.use((error, req, res, next) => {
    console.error('[Server Error]', error);
    if (res.headersSent) return next(error);
    if (req.path.startsWith('/api') || req.path.startsWith('/webhook')) {
        return res.status(500).json({ ok: false, message: 'An unexpected server error occurred.' });
    }
    return res.status(500).send('Internal Server Error');
});

app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (process.env.NODE_ENV !== 'production') {
    app.listen(PORT, () => {
        console.log(`Server running locally at http://localhost:${PORT}`);
    });
}

module.exports = app;
