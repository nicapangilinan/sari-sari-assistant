const express = require('express');
const { pool } = require('../db/database');
const { calculateSuggestedPrice } = require('../services/pricing');

const router = express.Router();

// GET /api/products/low-stock - return items at or below their low-stock threshold
router.get('/low-stock', async (req, res) => {
    try {
        const threshold = req.query.threshold !== undefined ? Number(req.query.threshold) : null;

        if (threshold !== null && (!Number.isFinite(threshold) || threshold < 0)) {
            return res.status(400).json({ error: 'Threshold must be a non-negative number.' });
        }

        const sql =
            threshold !== null
                ? `SELECT
                        id,
                        name,
                        barcode,
                        category,
                        unit_cost,
                        markup_percent,
                        round_step,
                        selling_price,
                        stock_qty,
                        main_stock_alert,
                        updated_at
                   FROM products
                   WHERE stock_qty <= ?
                   ORDER BY stock_qty ASC, name ASC`
                : `SELECT
                        id,
                        name,
                        barcode,
                        category,
                        unit_cost,
                        markup_percent,
                        round_step,
                        selling_price,
                        stock_qty,
                        main_stock_alert,
                        updated_at
                   FROM products
                   WHERE stock_qty <= main_stock_alert
                   ORDER BY stock_qty ASC, name ASC`;

        const params = threshold !== null ? [threshold] : [];
        const [rows] = await pool.query(sql, params);

        res.json({
            count: rows.length,
            low_stock_items: rows.map((item) => ({
                id: item.id,
                name: item.name,
                barcode: item.barcode,
                category: item.category,
                unit_cost: Number(Number(item.unit_cost).toFixed(2)),
                markup_percent: Number(Number(item.markup_percent).toFixed(2)),
                round_step: Number(Number(item.round_step).toFixed(2)),
                selling_price: Number(Number(item.selling_price).toFixed(2)),
                stock_qty: Number(item.stock_qty),
                main_stock_alert: Number(item.main_stock_alert),
                updated_at: item.updated_at,
            })),
        });
    } catch (err) {
        console.error('GET /api/products/low-stock error:', err.message);
        res.status(500).json({ error: 'Failed to load low-stock products.' });
    }
});

// GET /api/products - list all products ordered alphabetically
router.get('/', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM products ORDER BY name ASC');
        res.json({ products: rows });
    } catch (err) {
        console.error('GET /api/products error:', err.message);
        res.status(500).json({ error: 'Failed to load products.' });
    }
});

// POST /api/products - create a product and compute suggested retail price
router.post('/', async (req, res) => {
    try {
        const {
            name,
            unit_cost,
            selling_price,
            suggested_price,
            markup_percent,
            round_step,
            stock_qty = 0,
            main_stock_alert = 3,
            category = 'general',
            barcode = null,
        } = req.body;

        if (!name || String(name).trim() === '') {
            return res.status(400).json({ error: 'Product name is required.' });
        }

        const cleanCategory =
            category !== undefined && category !== null && String(category).trim() !== ''
                ? String(category).trim()
                : 'general';

        const alertThreshold = Number(main_stock_alert);
        if (!Number.isInteger(alertThreshold) || alertThreshold < 0) {
            return res.status(400).json({
                error: 'Main stock alert must be a non-negative integer.',
            });
        }

        const pricing = calculateSuggestedPrice({
            unitCost: unit_cost,
            markupPercent: markup_percent,
            roundStep: round_step ?? 1,
        });

        const providedPrice = selling_price ?? suggested_price;
        const finalSellingPrice =
            providedPrice !== undefined && providedPrice !== null && providedPrice !== ''
                ? Number(providedPrice)
                : pricing.suggestedPrice;

        if (!Number.isFinite(finalSellingPrice) || finalSellingPrice <= pricing.unitCost) {
            return res.status(400).json({
                error: 'Selling price must be higher than unit cost to protect profit.',
            });
        }

        const qty = Number(stock_qty);
        if (!Number.isInteger(qty) || qty < 0) {
            return res.status(400).json({
                error: 'Stock quantity must be a non-negative integer.',
            });
        }

        const [result] = await pool.query(
            `INSERT INTO products (
                name,
                barcode,
                category,
                unit_cost,
                selling_price,
                markup_percent,
                round_step,
                stock_qty,
                main_stock_alert
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                String(name).trim(),
                barcode,
                cleanCategory,
                pricing.unitCost,
                finalSellingPrice,
                pricing.markupPercent,
                pricing.roundStep,
                qty,
                alertThreshold,
            ]
        );

        const [createdRows] = await pool.query(
            'SELECT * FROM products WHERE id = ?',
            [result.insertId]
        );

        res.status(201).json({
            product: createdRows[0],
            pricing,
        });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'A product with this name already exists.' });
        }
        console.error('POST /api/products error:', err.message);
        res.status(400).json({ error: err.message || 'Failed to create product' });
    }
});

// PATCH /api/products/:id/stock - adjust stock by an integer delta (e.g., +10 restock or -1 sale)
router.patch('/:id/stock', async (req, res) => {
    const productId = Number(req.params.id);
    const delta = Number(req.body.delta);

    if (!Number.isInteger(productId) || productId <= 0) {
        return res.status(400).json({ error: 'Invalid product ID.' });
    }
    if (!Number.isInteger(delta) || delta === 0) {
        return res.status(400).json({ error: 'Stock delta must be a non-zero integer.' });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const [rows] = await conn.query(
            'SELECT id, stock_qty FROM products WHERE id = ? FOR UPDATE',
            [productId]
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'Product not found.' });
        }

        const nextStock = Number(rows[0].stock_qty) + delta;
        if (nextStock < 0) {
            await conn.rollback();
            return res.status(400).json({ error: 'Insufficient stock for this change.' });
        }

        await conn.query(
            'UPDATE products SET stock_qty = ? WHERE id = ?',
            [nextStock, productId]
        );

        await conn.commit();

        const [updatedRows] = await conn.query(
            'SELECT * FROM products WHERE id = ?',
            [productId]
        );

        res.json({ product: updatedRows[0] });
    } catch (err) {
        await conn.rollback();
        console.error('PATCH /api/products/:id/stock error:', err.message);
        res.status(500).json({ error: 'Failed to update stock' });
    } finally {
        conn.release();
    }
});

module.exports = router;