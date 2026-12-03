const express = require('express');
const { pool } = require('../db/database');

const router = express.Router();

function parsePositiveInt(value) {
    const num = Number(value);
    return Number.isInteger(num) && num > 0 ? num : null;
}

// GET /api/sales/summary - aggregate revenue, cost, profit, and units sold
router.get('/summary', async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT
                COUNT(*) AS transaction_count,
                COALESCE(SUM(qty_sold), 0) AS total_units_sold,
                COALESCE(SUM(total_amount), 0) AS total_revenue,
                COALESCE(SUM(unit_cost_at_sale * qty_sold), 0) AS total_cost,
                COALESCE(SUM(profit_amount), 0) AS total_profit
            FROM sales
        `);

        const summary = rows[0];
        res.json({
            summary: {
                transaction_count: Number(summary.transaction_count),
                total_units_sold: Number(summary.total_units_sold),
                total_revenue: Number(Number(summary.total_revenue).toFixed(2)),
                total_cost: Number(Number(summary.total_cost).toFixed(2)),
                total_profit: Number(Number(summary.total_profit).toFixed(2)),
            },
        });
    } catch (err) {
        console.error('GET /api/sales/summary error:', err.message);
        res.status(500).json({ error: 'Failed to load sales summary.' });
    }
});

// GET /api/sales - list recent sales joined with product name
router.get('/', async (req, res) => {
    try {
        const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
        if (!Number.isInteger(rawLimit) || rawLimit <= 0 || rawLimit > 200) {
            return res.status(400).json({
                error: 'Limit must be an integer between 1 and 200.',
            });
        }

        const [rows] = await pool.query(
            `SELECT
                s.id,
                s.product_id,
                p.name AS product_name,
                s.qty_sold,
                s.unit_price,
                s.unit_cost_at_sale,
                s.total_amount,
                s.profit_amount,
                s.sold_at
             FROM sales s
             INNER JOIN products p ON p.id = s.product_id
             ORDER BY s.sold_at DESC, s.id DESC
             LIMIT ?`,
            [rawLimit]
        );

        res.json({
            count: rows.length,
            sales: rows.map((row) => ({
                id: row.id,
                product_id: row.product_id,
                product_name: row.product_name,
                qty_sold: Number(row.qty_sold),
                unit_price: Number(Number(row.unit_price).toFixed(2)),
                unit_cost_at_sale: Number(Number(row.unit_cost_at_sale).toFixed(2)),
                total_amount: Number(Number(row.total_amount).toFixed(2)),
                profit_amount: Number(Number(row.profit_amount).toFixed(2)),
                sold_at: row.sold_at,
            })),
        });
    } catch (err) {
        console.error('GET /api/sales error:', err.message);
        res.status(500).json({ error: 'Failed to load sales history.' });
    }
});

// GET /api/sales/:id - fetch a single sale record by ID
router.get('/:id', async (req, res) => {
    const saleId = parsePositiveInt(req.params.id);
    if (!saleId) {
        return res.status(400).json({ error: 'Invalid sale ID.' });
    }

    try {
        const [rows] = await pool.query(
            `SELECT
                s.id,
                s.product_id,
                p.name AS product_name,
                s.qty_sold,
                s.unit_price,
                s.unit_cost_at_sale,
                s.total_amount,
                s.profit_amount,
                s.sold_at
             FROM sales s
             INNER JOIN products p ON p.id = s.product_id
             WHERE s.id = ?`,
            [saleId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Sale not found.' });
        }

        const row = rows[0];
        res.json({
            sale: {
                id: row.id,
                product_id: row.product_id,
                product_name: row.product_name,
                qty_sold: Number(row.qty_sold),
                unit_price: Number(Number(row.unit_price).toFixed(2)),
                unit_cost_at_sale: Number(Number(row.unit_cost_at_sale).toFixed(2)),
                total_amount: Number(Number(row.total_amount).toFixed(2)),
                profit_amount: Number(Number(row.profit_amount).toFixed(2)),
                sold_at: row.sold_at,
            },
        });
    } catch (err) {
        console.error('GET /api/sales/:id error:', err.message);
        res.status(500).json({ error: 'Failed to load sale.' });
    }
});

// POST /api/sales - record a sale and atomically decrement product stock
router.post('/', async (req, res) => {
    const productId = parsePositiveInt(req.body.product_id);
    const qtySold = Number(req.body.qty_sold);

    if (!productId) {
        return res.status(400).json({ error: 'Valid positive integer product_id is required.' });
    }
    if (!Number.isInteger(qtySold) || qtySold <= 0) {
        return res.status(400).json({ error: 'qty_sold must be a positive integer.' });
    }

    const conn = await pool.getConnection();
    try {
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
            return res.status(404).json({ error: 'Product not found.' });
        }

        const product = rows[0];
        const currentStock = Number(product.stock_qty);

        if (currentStock < qtySold) {
            await conn.rollback();
            return res.status(400).json({ error: 'Insufficient stock for this sale.' });
        }

        const unitPrice = Number(Number(product.selling_price).toFixed(2));
        const unitCostAtSale = Number(Number(product.unit_cost).toFixed(2));
        const totalAmount = Number((unitPrice * qtySold).toFixed(2));
        const profitAmount = Number(((unitPrice - unitCostAtSale) * qtySold).toFixed(2));
        const nextStock = currentStock - qtySold;

        await conn.query(
            'UPDATE products SET stock_qty = ? WHERE id = ?',
            [nextStock, productId]
        );

        const [insertResult] = await conn.query(
            `INSERT INTO sales (
                product_id,
                qty_sold,
                unit_price,
                unit_cost_at_sale,
                total_amount,
                profit_amount
             )
             VALUES (?, ?, ?, ?, ?, ?)`,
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
                s.sold_at
             FROM sales s
             INNER JOIN products p ON p.id = s.product_id
             WHERE s.id = ?`,
            [insertResult.insertId]
        );

        res.status(201).json({
            sale: createdSaleRows[0],
            remaining_stock: nextStock,
        });
    } catch (err) {
        await conn.rollback();
        console.error('POST /api/sales error:', err.message);
        res.status(500).json({ error: 'Failed to record sale.' });
    } finally {
        conn.release();
    }
});

module.exports = router;