import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcrypt'; 
import {
  listOrders, getOrder, createOrder, updateOrder, deleteOrder, httpError,
} from './orders.js';
import { pool } from './db.js';

const app = express();

app.use(cors());
app.use(express.json());

// --- HEALTH CHECK ---
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// --- ORDERS ---
app.get('/api/orders', async (_req, res, next) => {
  try { res.json(await listOrders()); } catch (e) { next(e); }
});

app.get('/api/orders/:id', async (req, res, next) => {
  try {
    const o = await getOrder(req.params.id);
    if (!o) throw httpError(404, 'Order not found.');
    res.json(o);
  } catch (e) { next(e); }
});

app.post('/api/orders', async (req, res, next) => {
  try { res.status(201).json(await createOrder(req.body)); } catch (e) { next(e); }
});

app.patch('/api/orders/:id', async (req, res, next) => {
  try { res.json(await updateOrder(req.params.id, req.body)); } catch (e) { next(e); }
});

app.delete('/api/orders/:id', async (req, res, next) => {
  try { await deleteOrder(req.params.id); res.status(204).end(); } catch (e) { next(e); }
});

// --- AUTHENTICATION ---
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { phone, password } = req.body;
    const { rows } = await pool.query('SELECT * FROM customers WHERE phone = $1', [phone]);
    if (rows.length === 0) throw httpError(401, 'Invalid phone or password');
    
    const user = rows[0];
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) throw httpError(401, 'Invalid phone or password');
    
    if (!user.is_active) throw httpError(403, 'Account is deactivated. Contact Admin.');
    
    const userInfo = { id: user.id, name: user.name, phone: user.phone, role: user.role };
    res.json({ user: userInfo });
  } catch (e) { next(e); }
});

// --- MANAGE USERS ---
app.get('/api/users', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, name, phone, role, is_active FROM customers WHERE role IN ('admin', 'staff') ORDER BY role DESC"
    );
    res.json(rows);
  } catch (e) { next(e); }
});

app.post('/api/users', async (req, res, next) => {
  try {
    const { name, phone, password, role } = req.body;
    const hash = await bcrypt.hash(password, 10);
    const finalRole = role === 'admin' ? 'admin' : 'staff';

    const { rows } = await pool.query(
      `INSERT INTO customers (name, phone, password, role, is_active) 
       VALUES ($1, $2, $3, $4, TRUE) 
       ON CONFLICT (phone) DO UPDATE SET password = EXCLUDED.password, name = EXCLUDED.name, role = EXCLUDED.role
       RETURNING id, name, phone, role, is_active`,
      [name, phone, hash, finalRole]
    );
    res.status(201).json(rows[0]);
  } catch (e) { next(e); }
});

app.patch('/api/users/:id/status', async (req, res, next) => {
  try {
    const { is_active } = req.body;
    const { rows } = await pool.query(
      'UPDATE customers SET is_active = $1 WHERE id = $2 RETURNING id, name, phone, role, is_active',
      [is_active, req.params.id]
    );
    if (rows.length === 0) throw httpError(404, 'User not found');
    res.json(rows[0]);
  } catch (e) { next(e); }
});

app.delete('/api/users/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT role FROM customers WHERE id = $1', [req.params.id]);
    if (rows.length === 0) throw httpError(404, 'User not found');
    if (rows[0].role === 'admin') throw httpError(400, 'Cannot delete the main Admin account');
    
    await pool.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
    res.status(204).end();
  } catch (e) { next(e); }
});

app.patch('/api/users/:id/password', async (req, res, next) => {
  try {
    const { password } = req.body;
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      'UPDATE customers SET password = $1 WHERE id = $2 RETURNING id, name, phone, role, is_active',
      [hash, req.params.id]
    );
    if (rows.length === 0) throw httpError(404, 'User not found');
    res.json(rows[0]);
  } catch (e) { next(e); }
});

// --- CUSTOMERS (Edit & Delete) ---
app.patch('/api/customers/:id', async (req, res, next) => {
  try {
    const { name, phone } = req.body;
    if (!name || !phone) throw httpError(400, 'Name and phone are required.');

    const existing = await pool.query('SELECT id FROM customers WHERE phone = $1 AND id != $2', [phone, req.params.id]);
    if (existing.rows.length > 0) throw httpError(400, 'Phone number already exists for another user.');

    const { rows } = await pool.query(
      'UPDATE customers SET name = $1, phone = $2 WHERE id = $3 RETURNING id, name, phone, role',
      [name, phone, req.params.id]
    );
    
    if (rows.length === 0) throw httpError(404, 'Customer not found');
    res.json(rows[0]);
  } catch (e) { next(e); }
});

app.delete('/api/customers/:id', async (req, res, next) => {
  try {
    const orders = await pool.query('SELECT id FROM orders WHERE customer_id = $1', [req.params.id]);
    if (orders.rows.length > 0) {
      throw httpError(400, 'Cannot delete a customer who has orders. Delete their orders first.');
    }

    const { rowCount } = await pool.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
    if (rowCount === 0) throw httpError(404, 'Customer not found');
    res.status(204).end();
  } catch (e) { next(e); }
});

// --- EXPENSES ---
app.get('/api/expenses', async (_req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT * FROM expenses ORDER BY created_at DESC');
    res.json(rows);
  } catch (e) { next(e); }
});

app.post('/api/expenses', async (req, res, next) => {
  try {
    const { title, amount, recorded_by } = req.body;
    const { rows } = await pool.query(
      'INSERT INTO expenses (title, amount, recorded_by) VALUES ($1, $2, $3) RETURNING *',
      [title, amount, recorded_by]
    );
    res.status(201).json(rows[0]);
  } catch (e) { next(e); }
});

app.patch('/api/expenses/:id', async (req, res, next) => {
  try {
    const { title, amount } = req.body || {};
    const parsedAmount =
      amount !== undefined && amount !== null && amount !== ''
        ? Number(amount)
        : null;

    if (parsedAmount !== null && (Number.isNaN(parsedAmount) || parsedAmount < 0)) {
      throw httpError(400, 'Invalid expense amount');
    }

    const { rows } = await pool.query(
      `UPDATE expenses
       SET title = COALESCE($1, title),
           amount = COALESCE($2, amount)
       WHERE id = $3
       RETURNING *`,
      [title !== undefined ? String(title).trim() : null, parsedAmount, req.params.id]
    );

    if (rows.length === 0) throw httpError(404, 'Expense not found');
    res.json(rows[0]);
  } catch (e) { next(e); }
});

app.delete('/api/expenses/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'DELETE FROM expenses WHERE id = $1 RETURNING *',
      [req.params.id]
    );
    if (rows.length === 0) throw httpError(404, 'Expense not found');
    res.status(204).end();
  } catch (e) { next(e); }
});

// --- SMS (NEXTSMS INTEGRATION) ---
app.post('/api/sms/send', async (req, res, next) => {
  try {
    const { to, message } = req.body || {};
    if (!to || !message) throw httpError(400, '"to" and "message" are required.');

    const username = process.env.NEXTSMS_USERNAME;
    const password = process.env.NEXTSMS_PASSWORD;
    const from = process.env.NEXTSMS_FROM || 'SOMEDICS';

    const auth = Buffer.from(`${username}:${password}`).toString('base64');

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
      console.error('NextSMS Error Details:', data);
      throw httpError(response.status, data.message || 'SMS sending failed via NextSMS');
    }

    res.json({ ok: true, result: data });
  } catch (e) { 
    next(e); 
  }
});

// --- ERROR HANDLER ---
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Zamc API running on http://localhost:${PORT}`));