const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'optik_okuma_db',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_LIMIT || 25),
  idleTimeout: 30000,
  queueLimit: 0,
  decimalNumbers: false, // DECIMAL(5,2) hassasiyetini korumak için string olarak al
});

module.exports = pool;
