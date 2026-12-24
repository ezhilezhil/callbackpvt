const express = require('express');
const webpush = require('web-push');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = __dirname;
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');

const HOSTINGER_STORE_URL = (process.env.HOSTINGER_STORE_URL || '').trim();
const HOSTINGER_STORE_SECRET = (process.env.HOSTINGER_STORE_SECRET || '').trim();
const USE_HOSTINGER = Boolean(HOSTINGER_STORE_URL && HOSTINGER_STORE_SECRET);

const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const USE_UPSTASH = !USE_HOSTINGER && Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_KEY = 'stealth_calc_subs';

function getStorageName() {
  if (USE_HOSTINGER) return 'hostinger';
  if (USE_UPSTASH) return 'upstash';
  return 'file';
}

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function loadOrCreateVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
      privateKey: process.env.VAPID_PRIVATE_KEY.trim()
    };
  }

  if (fs.existsSync(VAPID_FILE)) {
    return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
  }

  const keys = webpush.generateVapidKeys();
  fs.writeFileSync(VAPID_FILE, JSON.stringify(keys, null, 2));
  return keys;
}

async function loadSubscriptions() {
  if (USE_HOSTINGER) {
    try {
      const res = await fetch(HOSTINGER_STORE_URL, {
        headers: { 'X-Store-Secret': HOSTINGER_STORE_SECRET }
      });
      if (!res.ok) return {};
      const parsed = await res.json();
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  if (USE_UPSTASH) {
    try {
      const res = await fetch(`${UPSTASH_URL}/get/${REDIS_KEY}`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      if (!res.ok) return {};
      const data = await res.json();
      if (!data.result) return {};
      const parsed = JSON.parse(data.result);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  if (!fs.existsSync(SUBS_FILE)) {
    return {};
  }
  try {
    const data = JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
    if (data && ('her' in data || 'him' in data)) {
      const migrated = {};
      if (data.her) migrated.her = data.her;
      if (data.him) migrated.him = data.him;
      return migrated;
    }
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function saveSubscriptions(subs) {
  if (USE_HOSTINGER) {
    const res = await fetch(HOSTINGER_STORE_URL, {
      method: 'POST',
      headers: {
        'X-Store-Secret': HOSTINGER_STORE_SECRET,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(subs)
    });
    if (!res.ok) {
      throw new Error('Failed to persist subscriptions to Hostinger');
    }
    return;
  }

  if (USE_UPSTASH) {
    const res = await fetch(UPSTASH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(['SET', REDIS_KEY, JSON.stringify(subs)])
    });
    if (!res.ok) {
      throw new Error('Failed to persist subscriptions to Upstash');
    }
    return;
  }

  fs.writeFileSync(SUBS_FILE, JSON.stringify(subs, null, 2));
}

const vapidKeys = loadOrCreateVapidKeys();
const contactEmail = process.env.VAPID_EMAIL || 'mailto:admin@example.com';
webpush.setVapidDetails(contactEmail, vapidKeys.publicKey, vapidKeys.privateKey);

const DISGUISED_MESSAGES = {
  thinking: { title: 'Calculator', body: 'Memory updated (20.03)' },
  break: { title: 'Calculator', body: 'History synced — ready' },
  miss: { title: 'Calculator', body: 'Calculation saved (0.0)' },
  call: { title: 'Calculator', body: 'Backup complete' }
};

const CLEAR_MESSAGES = {
  thinking: { title: 'Calculator', body: 'Thinking of you ❤️' },
  break: { title: 'Calculator', body: 'On a break / free right now' },
  miss: { title: 'Calculator', body: 'Missing you right now' },
  call: { title: 'Calculator', body: 'Can you talk soon?' }
};

app.get('/api/vapid-public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.get('/api/status', async (req, res) => {
  const { deviceId } = req.query;
  const subs = await loadSubscriptions();
  const ids = Object.keys(subs).filter((id) => subs[id] && subs[id].endpoint);
  const otherDevices = deviceId ? ids.filter((id) => id !== deviceId).length : ids.length;
  res.json({
    totalDevices: ids.length,
    otherDevices,
    storage: getStorageName()
  });
});

app.post('/api/subscribe', async (req, res) => {
  const { deviceId, subscription } = req.body || {};
  if (!deviceId || !subscription || !subscription.endpoint) {
    return res.status(400).json({ error: 'Invalid deviceId or subscription' });
  }

  try {
    const subs = await loadSubscriptions();
    subs[deviceId] = subscription;
    await saveSubscriptions(subs);
    res.json({ ok: true, totalDevices: Object.keys(subs).length });
  } catch {
    res.status(500).json({ error: 'Failed to save subscription' });
  }
});

app.post('/api/notify', async (req, res) => {
  const { fromDeviceId, type = 'thinking', customText = '', disguised = true } = req.body || {};
  if (!fromDeviceId) {
    return res.status(400).json({ error: 'Missing fromDeviceId' });
  }

  const subs = await loadSubscriptions();
  const targetIds = Object.keys(subs).filter((id) => id !== fromDeviceId && subs[id] && subs[id].endpoint);

  if (targetIds.length === 0) {
    return res.status(404).json({
      error: 'Other phone is not connected yet. Open the app on the other phone once.'
    });
  }

  let payload;
  if (type === 'custom' && customText.trim()) {
    payload = {
      title: 'Calculator',
      body: disguised ? `Note saved: ${customText.trim()}` : customText.trim()
    };
  } else {
    const map = disguised ? DISGUISED_MESSAGES : CLEAR_MESSAGES;
    payload = map[type] || map.thinking;
  }

  let sentCount = 0;
  let changed = false;

  for (const id of targetIds) {
    try {
           await webpush.sendNotification(subs[id], JSON.stringify(payload), {
        urgency: 'high',
        TTL: 86400
      });
      sentCount++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        delete subs[id];
        changed = true;
      }
    }
  }

  if (changed) {
    await saveSubscriptions(subs);
  }

  if (sentCount === 0) {
    return res.status(410).json({
      error: 'Other phone subscription expired. Ask them to open the Calculator app once.'
    });
  }

  res.json({ ok: true, sentCount, payload });
});

app.listen(PORT, () => {
  console.log(`Stealth Calculator PWA running at http://localhost:${PORT} (storage: ${getStorageName()})`);
});
