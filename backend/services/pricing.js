function toSafeNumber(value, fallback) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function roundToStep(amount, step) {
    return Number((Math.round(amount / step) * step).toFixed(2));
}

function ceilToStep(amount, step) {
    return Number((Math.ceil(amount / step) * step).toFixed(2));
}

function calculateSuggestedPrice({
    unitCost,
    markupPercent = process.env.DEFAULT_MARKUP_PERCENT,
    roundStep = process.env.DEFAULT_ROUND_STEP,
}) {
    const cost = toSafeNumber(unitCost, NaN);
    if (!Number.isFinite(cost) || cost <= 0) {
        throw new Error('unitCost must be a positive number.');
    }

    const markup = toSafeNumber(markupPercent, 20);
    if (!Number.isFinite(markup) || markup < 0) {
        throw new Error('markupPercent must be a non-negative number.');
    }

    const step = toSafeNumber(roundStep, 1);
    if (!Number.isFinite(step) || step <= 0) {
        throw new Error('roundStep must be a positive number.');
    }

    // 1. Apply markup to unit cost
    const rawPrice = cost * (1 + markup / 100);

    // 2. Round to nearest retail step
    let suggested = roundToStep(rawPrice, step);

    // 3. Profit guardrail: ensure suggested price stays strictly above unit cost
    if (suggested <= cost) {
        const steppedUp = ceilToStep(Math.max(rawPrice, cost), step);
        suggested =
            steppedUp > cost
                ? steppedUp
                : Number((cost + Math.min(step, 0.01)).toFixed(2));
    }

    const roundedPrice = Number(suggested.toFixed(2));
    const estimatedProfit = Number((roundedPrice - cost).toFixed(2));

    return {
        unitCost: Number(cost.toFixed(2)),
        markupPercent: markup,
        roundStep: step,
        suggestedPrice: roundedPrice,
        estimatedProfit,
    };
}

module.exports = { calculateSuggestedPrice };