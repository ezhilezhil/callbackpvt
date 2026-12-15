const express = require('express');
const webpush = require('web-push');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = __dirname;
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');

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
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY
    };
  }

  if (fs.existsSync(VAPID_FILE)) {
    return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
  }

  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_FILE, JSON.stringify(keys, null, 2));
  return keys;
}

function loadSubscriptions() {
  if (!fs.existsSync(SUBS_FILE)) {
    return { her: null, him: null };
  }
  try {
    return JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
  } catch {
    return { her: null, him: null };
  }
}

function saveSubscriptions(subs) {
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

app.get('/api/status', (req, res) => {
  const subs = loadSubscriptions();
  res.json({
    herConnected: Boolean(subs.her),
    himConnected: Boolean(subs.him)
  });
});

app.post('/api/subscribe', (req, res) => {
  const { role, subscription } = req.body || {};
  if (!['her', 'him'].includes(role) || !subscription || !subscription.endpoint) {
    return res.status(400).json({ error: 'Invalid role or subscription' });
  }

  const subs = loadSubscriptions();
  subs[role] = subscription;
  saveSubscriptions(subs);

  res.json({ ok: true, role });
});

app.post('/api/notify', async (req, res) => {
  const { from, type = 'thinking', customText = '', disguised = true } = req.body || {};
  if (!['her', 'him'].includes(from)) {
    return res.status(400).json({ error: 'Invalid sender role' });
  }

  const targetRole = from === 'her' ? 'him' : 'her';
  const subs = loadSubscriptions();
  const targetSub = subs[targetRole];

  if (!targetSub) {
    return res.status(404).json({
      error: `The other phone (${targetRole}) has not enabled notifications yet.`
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

  try {
    await webpush.sendNotification(targetSub, JSON.stringify(payload), {
      urgency: 'high',
      TTL: 60
    });
    res.json({ ok: true, sentTo: targetRole, payload });
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      subs[targetRole] = null;
      saveSubscriptions(subs);
      return res.status(410).json({
        error: `Notification subscription expired for ${targetRole}. Please re-enable on that phone.`
      });
    }
    res.status(500).json({ error: 'Failed to send push notification' });
  }
});

app.listen(PORT, () => {
  console.log(`Stealth Calculator PWA running at http://localhost:${PORT}`);
});
