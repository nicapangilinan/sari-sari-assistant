const express = require('express');
const { pool } = require('../db/database');
const { calculateSuggestedPrice } = require('../services/pricing');

const router = express.Router();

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
            barcode = null,
        } = req.body;

        if (!name || String(name).trim() === '') {
            return res.status(400).json({ error: 'Product name is required.' });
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
        if (!Number.isFinite(qty) || qty < 0) {
            return res.status(400).json({ error: 'Stock quantity cannot be negative.' });
        }

        const [result] = await pool.query(
            `INSERT INTO products (name, barcode, unit_cost, selling_price, markup_percent, round_step, stock_qty)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                String(name).trim(),
                barcode,
                pricing.unitCost,
                finalSellingPrice,
                pricing.markupPercent,
                pricing.roundStep,
                qty,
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
        console.error('POST /api/products error:', err.message);
        res.status(400).json({ error: err.message || 'Failed to create product' });
    }
});

// PATCH /api/products/:id/stock - adjust stock by a delta (e.g., +10 restock or -1 sale)
router.patch('/:id/stock', async (req, res) => {
    const productId = Number(req.params.id);
    const delta = Number(req.body.delta);

    if (!Number.isInteger(productId) || productId <= 0) {
        return res.status(400).json({ error: 'Invalid product ID.' });
    }
    if (!Number.isFinite(delta) || delta === 0) {
        return res.status(400).json({ error: 'Stock delta must be a non-zero number.' });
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