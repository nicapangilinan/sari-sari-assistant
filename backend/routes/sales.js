const express = require('express');
const { pool } = require('../db/database');

const router = express.Router();

// GET /api/sales/summary - aggregate revenue, profit, units sold, and top products
router.get('/summary', async (req, res) => {
    try {
        const { period, from, to } = req.query;
        const conditions = [];
        const params = [];

        if (period === 'today') {
            conditions.push('DATE(s.sold_at) = CURDATE()');
        } else {
            if (from) {
                conditions.push('DATE(s.sold_at) >= ?');
                params.push(from);
            }
            if (to) {
                conditions.push('DATE(s.sold_at) <= ?');
                params.push(to);
            }
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const [totalsRows] = await pool.query(
            `SELECT
                COUNT(*) AS total_transactions,
                COALESCE(SUM(s.qty_sold), 0) AS total_units_sold,
                COALESCE(SUM(s.total_amount), 0) AS total_revenue,
                COALESCE(SUM(s.profit_amount), 0) AS total_profit
             FROM sales s
             ${whereClause}`,
            params
        );

        const [topProducts] = await pool.query(
            `SELECT
                p.id AS product_id,
                p.name AS product_name,
                COALESCE(SUM(s.qty_sold), 0) AS units_sold,
                COALESCE(SUM(s.total_amount), 0) AS revenue,
                COALESCE(SUM(s.profit_amount), 0) AS profit
             FROM sales s
             JOIN products p ON p.id = s.product_id
             ${whereClause}
             GROUP BY p.id, p.name
             ORDER BY revenue DESC
             LIMIT 5`,
            params
        );

        const row = totalsRows[0];

        res.json({
            summary: {
                total_transactions: Number(row.total_transactions),
                total_units_sold: Number(row.total_units_sold),
                total_revenue: Number(Number(row.total_revenue).toFixed(2)),
                total_profit: Number(Number(row.total_profit).toFixed(2)),
            },
            top_products: topProducts.map((item) => ({
                product_id: item.product_id,
                product_name: item.product_name,
                units_sold: Number(item.units_sold),
                revenue: Number(Number(item.revenue).toFixed(2)),
                profit: Number(Number(item.profit).toFixed(2)),
            })),
        });
    } catch (err) {
        console.error('GET /api/sales/summary error:', err.message);
        res.status(500).json({ error: 'Failed to load sales summary.' });
    }
});

// GET /api/sales - list recent sales with products name
router.get('/', async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT
                s.id,
                s.product_id,
                p.name AS product_name,
                s.qty_sold,
                s.unit_price,
                s.unit_cost_at_sale,
                s.total_amount,
                s.profit_amount,
                s.sold_at,
            FROM sales s
            JOIN products p ON p.id = s.product_id
            ORDER BY s.sold_at DESC, s.id DESC
        `);
        res.json({ sales: rows });
    } catch (err) {
        console.error('GET /api/sales error', err.message);
        res.status(500).json({ error: 'Failed to load sales. ' });
    }
});

// POST /api/sales - record a sale, deduct stock, and calculate profit automatically
router.post('/', async (req, res) => {
    const productId = Number(req.body.product_id);
    const qtySold = Number(req.body.qty_sold);
    const customUnitPrice = req.body.unit_price;

    if (!Number.isInteger(productId) || productId <= 0) {
        return res.status(400).json({ error: 'Valid product_id is required. ' });
    }
    if (!Number.isInteger(qtySold) || qtySold <= 0) {
        return res.status(400).json({ error: 'qty_sold must be positive whole number.' });
    }

    let conn;
    try {
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [rows] = await conn.query(
            `SELECT id, name, unit_cost, selling_price, stock_qty
             FROM products
             WHERE id = ?
             FOR UPDATE`,
            [productId]
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'Product not found.' })
        }

        const product = rows[0];
        const currentStock = Number(product.stock_qty);

        if (currentStock < qtySold) {
            await conn.rollback();
            return res.status(400).json({
                error: `Insufficient stock. Available: ${currentStock}, requested: ${qtySold}`,
            });
        }

        const rawPrice = customUnitPrice !== undefined && customUnitPrice !== null && customUnitPrice !== ''
            ? Number(customUnitPrice)
            : Number(product.selling_price);

        if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
            await conn.rollback();
            return res.status(400).json({ error: 'Invalid unit_price' });
        }

        const unitCostAtSale = Number(product.unit_cost);
        const unitPrice = Number(rawPrice.toFixed(2));
        const totalAmount = Number((unitPrice * qtySold).toFixed(2));
        const profitAmount = Number(((unitPrice - unitCostAtSale) * qtySold).toFixed(2));
        const nextStock = currentStock - qtySold;

        await conn.query('UPDATE products SET stock_qty = ? WHERE id = ?',
            [nextStock, productId]
        );

        const [saleResult] = await conn.query(`
            INSERT INTO sales (
                product_id,
                qty_sold,
                unit_price,
                unit_cost_at_sale,
                total_amount,
                profit_amount
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [productId, qtySold, unitPrice, unitCostAtSale, totalAmount, profitAmount]
        );

        await conn.commit();

        const [createdSaleRows] = await conn.query(
            `SELECT
                s.id,
                s.product_id,
                p.name AS product_name,
                s.qty_sold,
                s.unit_price,
                s.unit_cost_at_sale,
                s.total_amount,
                s.profit_amount,
                s.sold_at,
                p.stock_qty AS remaining_stock
             FROM sales s
             JOIN products p ON p.id = s.product_id
             WHERE s.id = ?`,
            [saleResult.insertId]
        );

        res.status(201).json({ sale: createdSaleRows[0] });
    } catch (err) {
        await conn.rollback();
        console.error('POST /api/sales error:', err.message);
        res.status(500).json({ error: 'Failed to record sale.' });
    } finally {
        conn.release();
    }
});

module.exports = router;