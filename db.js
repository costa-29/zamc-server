import 'dotenv/config';
import { Pool } from '@neondatabase/serverless';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set — copy your Neon connection string into server/.env');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});
