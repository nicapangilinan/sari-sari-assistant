function toSafeNumber(value, fallback) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function roundToStep(amount, step) {
    return Math.round(amount / step) * step;
}

function calculateSuggestedPrice({
    unitCost,
    markupPercent = process.env.DEFAULT_MARKUP_PERCENT,
    roundStep = process.env.DEFAULT_ROUND_STEP,
}) {
    const cost = toSafeNumber(unitCost, NaN);
    if (!Number.isFinite(cost) || cost <= 0) {
        throw new Error('unitCost must be positive number.');
    }

    const markup = toSafeNumber(markupPercent, 20);
    if (markup < 0) {
        throw new Error('markupPercent cannot be negative.');
    }

    const step = toSafeNumber(roundStep, 1);
    if (!Number.isFinite(step) || step <= 0) {
        throw new Error('roundStep must be a positive number. ');
    }

    // 1. Apply markup unit cost
    const rawPrice = cost * (1 + markup / 100);

    // 2. Round to convenient retail step 
    let suggested = roundToStep(rawPrice, step);

    // 3. Profit guardrail: ensure suggested price always stays strictly above unitCost
    const minProfitablePrice = roundToStep(cost + step, step);
    if (suggested <= cost) {
        suggested = Math.max(minProfitablePrice, Number((cost + step).toFixed(2)));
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