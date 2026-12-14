import { pool } from './db.js';

// Automatically ensure payment columns exist in Neon PostgreSQL without losing existing data
await pool.query(`
  ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'unpaid',
    ADD COLUMN IF NOT EXISTS amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0
`);

const SELECT_ORDERS = `
  SELECT
    o.id,
    o.customer_id AS "customerId", -- 👈 Added this line
    c.name  AS "customerName",
    c.phone,
    o.total::float AS total,
    o.payment_status AS "paymentStatus",
    o.amount_paid::float AS "amountPaid",
    o.staff_name AS "staffName",
    o.status,
    o.sms_sent  AS "smsSent",
    o.sms_sent_at AS "smsSentAt",
    o.ready_at  AS "readyAt",
    o.created_at AS "createdAt",
    COALESCE(
      json_agg(
        json_build_object(
          'garmentId', oi.garment_id,
          'name',      oi.name,
          'qty',       oi.qty,
          'price',     oi.price::float
        ) ORDER BY oi.id
      ) FILTER (WHERE oi.id IS NOT NULL),
      '[]'::json
    ) AS items
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
  LEFT JOIN order_items oi ON oi.order_id = o.id
`;

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export async function listOrders() {
  const { rows } = await pool.query(
    `${SELECT_ORDERS} GROUP BY o.id, o.customer_id, c.name, c.phone, o.staff_name ORDER BY o.created_at DESC`
  );
  return rows;
}

export async function getOrder(id) {
  const { rows } = await pool.query(
    `${SELECT_ORDERS} WHERE o.id = $1 GROUP BY o.id, o.customer_id, c.name, c.phone, o.staff_name`,
    [id]
  );
  return rows[0] || null;
}

export async function createOrder({ customerName, phone, items, staffName, paymentStatus, amountPaid }) {
  if (!customerName?.trim()) throw httpError(400, 'Customer name is required.');
  if (!phone?.trim()) throw httpError(400, 'Phone number is required.');
  if (!Array.isArray(items) || items.length === 0)
    throw httpError(400, 'At least one garment is required.');

  const total = items.reduce((s, i) => s + Number(i.qty) * Number(i.price), 0);

  let normalizedStatus = ['paid', 'deposit', 'unpaid'].includes(paymentStatus) ? paymentStatus : 'unpaid';
  let normalizedPaid = Number(amountPaid) || 0;

  if (normalizedStatus === 'paid') {
    normalizedPaid = total;
  } else if (normalizedStatus === 'unpaid') {
    normalizedPaid = 0;
  } else if (normalizedStatus === 'deposit') {
    if (normalizedPaid <= 0 || normalizedPaid >= total) {
      throw httpError(400, 'Deposit amount must be greater than 0 and less than total.');
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Automatically set role to 'customer' when creating a new order
    const { rows: [customer] } = await client.query(
      `INSERT INTO customers (name, phone, role) VALUES ($1, $2, 'customer')
       ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [customerName.trim(), phone.trim()]
    );

    const { rows: [order] } = await client.query(
      `INSERT INTO orders (customer_id, total, payment_status, amount_paid, staff_name)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [customer.id, total, normalizedStatus, normalizedPaid, staffName || 'System Admin']
    );

    for (const it of items) {
      if (!(Number(it.qty) > 0))
        throw httpError(400, 'Quantity must be greater than zero.');
      await client.query(
        `INSERT INTO order_items (order_id, garment_id, name, qty, price)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, it.garmentId, it.name, Number(it.qty), Number(it.price)]
      );
    }

    // --- SEND SMS TO ADMIN ---
    try {
      const { rows: adminRows } = await client.query("SELECT phone FROM customers WHERE role = 'admin' LIMIT 1");
      
      if (adminRows.length > 0) {
        const adminPhone = adminRows[0].phone;
        const smsMessage = `New Order Alert: ${customerName} - Total TZS ${total.toLocaleString()}, Paid TZS ${normalizedPaid.toLocaleString()} (${normalizedStatus.toUpperCase()}) (Staff: ${staffName || 'Admin'}). Order ${order.id}.`;
        
        console.log(`\n📱 [SMS TRIGGERED TO ADMIN: ${adminPhone}]`);
        console.log(`Message: ${smsMessage}\n`);
      }
    } catch (smsErr) {
      console.error('Failed to send admin SMS:', smsErr.message);
    }

    await client.query('COMMIT');
    return await getOrder(order.id);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function updateOrder(id, patch) {
  const map = {
    status: 'status',
    smsSent: 'sms_sent',
    readyAt: 'ready_at',
    paymentStatus: 'payment_status',
    amountPaid: 'amount_paid',
  };
  const sets = [];
  const vals = [];
  let n = 1;

  for (const key of Object.keys(map)) {
    if (patch[key] === undefined) continue;
    sets.push(`${map[key]} = $${n++}`);
    vals.push(patch[key]);
  }

  if (patch.smsSent === true) {
    sets.push(`sms_sent_at = $${n++}`);
    vals.push(new Date().toISOString());
  }

  if (sets.length === 0) return getOrder(id);

  vals.push(id);
  const { rowCount } = await pool.query(
    `UPDATE orders SET ${sets.join(', ')} WHERE id = $${n}`,
    vals
  );
  if (rowCount === 0) throw httpError(404, `Order ${id} not found.`);
  return getOrder(id);
}

export async function deleteOrder(id) {
  const { rowCount } = await pool.query(`DELETE FROM orders WHERE id = $1`, [id]);
  if (rowCount === 0) throw httpError(404, `Order ${id} not found.`);
}