const express = require('express');
const { pool } = require('../db/database');
const { calculateSuggestedPrice } = require('../services/pricing');

const router = express.Router();

function parsePositiveInt(value) {
    const num = Number(value);
    return Number.isInteger(num) && num > 0 ? num : null;
}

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

// GET /api/products/:id - fetch a single product by ID
router.get('/:id', async (req, res) => {
    const productId = parsePositiveInt(req.params.id);
    if (!productId) {
        return res.status(400).json({ error: 'Invalid product ID.' });
    }

    try {
        const [rows] = await pool.query('SELECT * FROM products WHERE id = ?', [productId]);
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Product not found.' });
        }

        res.json({ product: rows[0] });
    } catch (err) {
        console.error('GET /api/products/:id error:', err.message);
        res.status(500).json({ error: 'Failed to load product.' });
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

// PATCH /api/products/:id - update product metadata, pricing, or low-stock threshold
router.patch('/:id', async (req, res) => {
    const productId = parsePositiveInt(req.params.id);
    if (!productId) {
        return res.status(400).json({ error: 'Invalid product ID.' });
    }

    const allowedFields = [
        'name',
        'barcode',
        'category',
        'unit_cost',
        'markup_percent',
        'round_step',
        'selling_price',
        'main_stock_alert',
    ];

    const hasAnyField = allowedFields.some((field) =>
        Object.prototype.hasOwnProperty.call(req.body, field)
    );

    if (!hasAnyField) {
        return res.status(400).json({
            error: 'No valid product fields provided for update.',
        });
    }

    try {
        const [existingRows] = await pool.query('SELECT * FROM products WHERE id = ?', [productId]);
        if (existingRows.length === 0) {
            return res.status(404).json({ error: 'Product not found.' });
        }

        const current = existingRows[0];

        let nextName = String(current.name);
        if (Object.prototype.hasOwnProperty.call(req.body, 'name')) {
            if (!req.body.name || String(req.body.name).trim() === '') {
                return res.status(400).json({ error: 'Product name cannot be empty.' });
            }
            nextName = String(req.body.name).trim();
        }

        let nextBarcode = current.barcode;
        if (Object.prototype.hasOwnProperty.call(req.body, 'barcode')) {
            nextBarcode = req.body.barcode === '' ? null : req.body.barcode;
        }

        let nextCategory = current.category;
        if (Object.prototype.hasOwnProperty.call(req.body, 'category')) {
            if (!req.body.category || String(req.body.category).trim() === '') {
                return res.status(400).json({ error: 'Category cannot be empty.' });
            }
            nextCategory = String(req.body.category).trim();
        }

        let nextAlert = Number(current.main_stock_alert);
        if (Object.prototype.hasOwnProperty.call(req.body, 'main_stock_alert')) {
            const parsedAlert = Number(req.body.main_stock_alert);
            if (!Number.isInteger(parsedAlert) || parsedAlert < 0) {
                return res.status(400).json({
                    error: 'Main stock alert must be a non-negative integer.',
                });
            }
            nextAlert = parsedAlert;
        }

        const nextCostInput = Object.prototype.hasOwnProperty.call(req.body, 'unit_cost')
            ? req.body.unit_cost
            : Number(current.unit_cost);

        const nextMarkupInput = Object.prototype.hasOwnProperty.call(req.body, 'markup_percent')
            ? req.body.markup_percent
            : Number(current.markup_percent);

        const nextStepInput = Object.prototype.hasOwnProperty.call(req.body, 'round_step')
            ? req.body.round_step
            : Number(current.round_step);

        const pricing = calculateSuggestedPrice({
            unitCost: nextCostInput,
            markupPercent: nextMarkupInput,
            roundStep: nextStepInput,
        });

        const hasExplicitSellingPrice = Object.prototype.hasOwnProperty.call(
            req.body,
            'selling_price'
        );
        const pricingChanged =
            Object.prototype.hasOwnProperty.call(req.body, 'unit_cost') ||
            Object.prototype.hasOwnProperty.call(req.body, 'markup_percent') ||
            Object.prototype.hasOwnProperty.call(req.body, 'round_step');

        let nextSellingPrice;
        if (hasExplicitSellingPrice) {
            nextSellingPrice = Number(req.body.selling_price);
        } else if (pricingChanged) {
            nextSellingPrice = pricing.suggestedPrice;
        } else {
            nextSellingPrice = Number(current.selling_price);
        }

        if (!Number.isFinite(nextSellingPrice) || nextSellingPrice <= pricing.unitCost) {
            return res.status(400).json({
                error: 'Selling price must be higher than unit cost to protect profit.',
            });
        }

        await pool.query(
            `UPDATE products
             SET name = ?,
                 barcode = ?,
                 category = ?,
                 unit_cost = ?,
                 markup_percent = ?,
                 round_step = ?,
                 selling_price = ?,
                 main_stock_alert = ?
             WHERE id = ?`,
            [
                nextName,
                nextBarcode,
                nextCategory,
                pricing.unitCost,
                pricing.markupPercent,
                pricing.roundStep,
                Number(nextSellingPrice.toFixed(2)),
                nextAlert,
                productId,
            ]
        );

        const [updatedRows] = await pool.query('SELECT * FROM products WHERE id = ?', [productId]);

        res.json({
            product: updatedRows[0],
            pricing,
        });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'A product with this name already exists.' });
        }
        console.error('PATCH /api/products/:id error:', err.message);
        res.status(400).json({ error: err.message || 'Failed to update product.' });
    }
});

// PATCH /api/products/:id/stock - adjust stock by an integer delta (e.g., +10 restock or -1 sale)
router.patch('/:id/stock', async (req, res) => {
    const productId = parsePositiveInt(req.params.id);
    const delta = Number(req.body.delta);

    if (!productId) {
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