const mysql = require('mysql2/promise');

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

async function initDb() {
    const conn = await pool.getConnection();
    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS products (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(150) NOT NULL UNIQUE,
                barcode VARCHAR(100) NULL DEFAULT NULL,
                category VARCHAR(60) NOT NULL DEFAULT 'general',
                unit_cost DECIMAL(10, 2) NOT NULL CHECK (unit_cost > 0),
                markup_percent DECIMAL(6, 2) NOT NULL DEFAULT 20.00 CHECK (markup_percent >= 0),
                round_step DECIMAL(6, 2) NOT NULL DEFAULT 0.50 CHECK (round_step > 0),
                selling_price DECIMAL(10, 2) NOT NULL CHECK (selling_price > unit_cost),
                stock_qty INT NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
                main_stock_alert INT NOT NULL DEFAULT 3 CHECK (main_stock_alert >= 0),
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB;
        `);

        await conn.query(`
            CREATE TABLE IF NOT EXISTS sales (
                id INT AUTO_INCREMENT PRIMARY KEY,
                product_id INT NOT NULL,
                qty_sold INT NOT NULL CHECK (qty_sold > 0),
                unit_price DECIMAL(10, 2) NOT NULL CHECK (unit_price > 0),
                unit_cost_at_sale DECIMAL(10, 2) NOT NULL CHECK (unit_cost_at_sale > 0),
                total_amount DECIMAL(10, 2) NOT NULL CHECK (total_amount > 0),
                profit_amount DECIMAL(10, 2) NOT NULL,
                sold_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT fk_sales_product
                    FOREIGN KEY (product_id) REFERENCES products(id)
                    ON DELETE RESTRICT
            ) ENGINE=InnoDB;
        `);
    } finally {
        conn.release();
    }
}

module.exports = { pool, initDb };