/**
 * Rider payout for one delivery, from the admin's distance-slab rules.
 *
 * How a slab is read:
 *   basePayout      - a flat amount for the trip. Every slab may have one; the rider gets the
 *                     highest base payout among the slabs the trip reaches (the first slab is
 *                     always reached, a later slab once the trip goes past its minDistance).
 *                     Counted once, never added up across slabs.
 *   commissionPerKm - charged only on the kilometres that actually fall inside that slab,
 *                     i.e. from the slab's own minDistance upwards.
 *
 * Taking the highest base reached means the payout never drops as the distance grows.
 *
 * Example: "0-3 km: base 20", "3-6 km: base 40", "6+ km: base 40, per-km 10":
 *   2.0 km -> 20
 *   3.0 km -> 20            (the 3-6 slab starts only after 3 km)
 *   4.5 km -> 40
 *   6.0 km -> 40
 *   8.0 km -> 40 + 2*10 = 60
 *
 * Older single-base setups still pay the same, e.g. "0-3 km: base 20" + "3+ km: per-km 6":
 *   5.0 km -> 20 + 2*6 = 32
 *
 * A per-km value on the first slab is charged from 0 km, so a flat "₹20 for 0-3 km"
 * must have its per-km left at 0 - otherwise 1.4 km pays 20 + 1.4 * perKm.
 *
 * A missing or zero distance (no coordinates, or the same spot) still pays the first slab's
 * base: the rider made the trip, so they are never paid nothing for it.
 */
export function computeRiderEarningFromRules(distanceKm, rules) {
    const list = Array.isArray(rules) ? rules.filter(Boolean) : [];
    if (!list.length) return 0;

    const raw = distanceKm == null ? NaN : Number(distanceKm);
    const d = Number.isFinite(raw) && raw > 0 ? raw : 0;

    const sorted = [...list].sort(
        (a, b) => (Number(a.minDistance) || 0) - (Number(b.minDistance) || 0),
    );

    let base = 0;
    let perKmTotal = 0;
    sorted.forEach((r, index) => {
        const min = Number(r.minDistance || 0);
        // The lowest slab covers the start of the trip, so it is always reached; normally that
        // is the "0 - x km" slab, and if the admin has none, the lowest slab stands in for it.
        const reached = index === 0 || d > min;
        if (!reached) return;

        const slabBase = Number(r.basePayout || 0);
        if (Number.isFinite(slabBase) && slabBase > base) base = slabBase;

        const perKm = Number(r.commissionPerKm || 0);
        if (!Number.isFinite(perKm) || perKm <= 0 || d <= min) return;
        const max = r.maxDistance == null ? null : Number(r.maxDistance);
        const upper = max == null || !Number.isFinite(max) ? d : Math.min(d, max);
        const kmInSlab = Math.max(0, upper - min);
        if (kmInSlab > 0) perKmTotal += kmInSlab * perKm;
    });

    const earning = base + perKmTotal;
    if (!Number.isFinite(earning) || earning <= 0) return 0;
    return Math.round(earning);
}

export default computeRiderEarningFromRules;
