import express from 'express';
const router = express.Router();

router.post('/send', async (req, res) => {
  const { to, message } = req.body;

  if (!to || !message) {
    return res.status(400).json({ error: 'Phone number and message are required.' });
  }

  const username = process.env.NEXTSMS_USERNAME;
  const password = process.env.NEXTSMS_PASSWORD;
  const from = process.env.NEXTSMS_FROM || 'SOMEDICS';

  // Create Basic Auth token using the NextSMS standard
  const auth = Buffer.from(`${username}:${password}`).toString('base64');

  try {
    // Note: Using the base URL from your documentation screenshot
    const response = await fetch('https://messaging-service.co.tz/api/sms/v1/text/single', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${auth}`,
      },
      body: JSON.stringify({
        from: from,
        to: to, 
        text: message,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('NextSMS Error:', data);
      return res.status(response.status).json({ error: data.message || 'SMS sending failed' });
    }

    res.json({ success: true, data });
  } catch (error) {
    console.error('Network Error:', error);
    res.status(500).json({ error: 'Failed to connect to SMS provider' });
  }
});

export default router;