require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { pool, initDb } = require('./db/database');
const productsRouter = require('./routes/products');
const salesRouter = require('./routes/sales');

const app = express();
const PORT = Number(process.env.PORT);

//Middleware pipeline 
app.use(cors());
app.use(express.json());

//Health check to verify server + database pool connectivity
app.get('/api/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok', database: 'connected' });
    } catch (err) {
        console.error('GET /api/health error', err.message);
        res.status(500).json({ status: 'error', database: 'unreachable' });
    }
});

// Mount product routes
app.use('/api/products', productsRouter);
app.use('/api/sales', salesRouter);

// 404 fallback for unknown routes
app.use((req, res) => {
    res.status(404).json({ error: 'Route not found' });
});

async function startServer() {
    await initDb();
    app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
    });
}

startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
});