import mongoose from 'mongoose';
import { FoodUser } from '../../../../core/users/user.model.js';
import { FoodOrder } from '../../orders/models/order.model.js';
import { FoodLoyaltyTransaction } from '../../loyalty/models/loyaltyPoint.model.js';
import { getLoyaltySettings, getReferralLevelPoints } from '../../loyalty/services/loyalty.service.js';
import { ValidationError, NotFoundError } from '../../../../core/auth/errors.js';

// How many generations of the referral chain are SHOWN (earnings are paid to the direct referrer only).
const TREE_DEPTH = 3;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sid = (x) => String(x);

/** points -> rupees using the admin's redemption rate (10 points = Rs 1 by default). */
const valueOf = (points, rate) => round2((Number(points) || 0) / (Number(rate) || 1));

/** Delivered-order count and points earned from the user's OWN orders, for a set of users. */
async function ownOrderStats(userIds) {
    if (!userIds.length) return new Map();
    const ids = userIds.map((x) => new mongoose.Types.ObjectId(sid(x)));
    const [orders, earned] = await Promise.all([
        FoodOrder.aggregate([
            { $match: { userId: { $in: ids }, orderStatus: 'delivered' } },
            { $group: { _id: '$userId', orders: { $sum: 1 }, spent: { $sum: { $ifNull: ['$pricing.total', 0] } } } },
        ]),
        FoodLoyaltyTransaction.aggregate([
            { $match: { userId: { $in: ids }, type: 'earn' } },
            { $group: { _id: '$userId', points: { $sum: '$points' } } },
        ]),
    ]);
    const map = new Map(ids.map((id) => [sid(id), { orders: 0, spent: 0, ownPoints: 0 }]));
    orders.forEach((o) => Object.assign(map.get(sid(o._id)), { orders: o.orders, spent: round2(o.spent) }));
    earned.forEach((e) => { map.get(sid(e._id)).ownPoints = e.points; });
    return map;
}

async function loadChildrenMap() {
    const edges = await FoodUser.find({ referredBy: { $ne: null } }).select('_id referredBy').lean();
    const children = new Map();
    for (const e of edges) {
        const key = sid(e.referredBy);
        if (!children.has(key)) children.set(key, []);
        children.get(key).push(sid(e._id));
    }
    return { edges, children };
}

/** All referrers with their network size, referral earnings per level and own-order points. */
export async function listReferralNetwork(query = {}) {
    const settings = await getLoyaltySettings();
    const rate = Number(settings.pointsPerRupeeRedemption) || 1;
    const { edges, children } = await loadChildrenMap();

    const referrerIds = [...children.keys()];
    const users = referrerIds.length
        ? await FoodUser.find({ _id: { $in: referrerIds } }).select('_id name phone referredBy createdAt').lean()
        : [];

    const [ledger, own] = await Promise.all([
        FoodLoyaltyTransaction.aggregate([
            { $match: { type: 'referral_earn' } },
            {
                $group: {
                    _id: { userId: '$userId', level: '$metadata.level' },
                    points: { $sum: '$points' },
                    orders: { $sum: 1 },
                },
            },
        ]),
        ownOrderStats(referrerIds),
    ]);

    const earnedBy = new Map();
    for (const l of ledger) {
        const key = sid(l._id.userId);
        const cur = earnedBy.get(key) || { levels: [0, 0, 0], orders: 0 };
        const idx = Math.min(Math.max(Number(l._id.level) || 1, 1), TREE_DEPTH) - 1;
        cur.levels[idx] += l.points;
        cur.orders += l.orders;
        earnedBy.set(key, cur);
    }

    const referredByIds = [...new Set(users.map((u) => u.referredBy).filter(Boolean).map(sid))];
    const uplines = referredByIds.length
        ? await FoodUser.find({ _id: { $in: referredByIds } }).select('_id name phone').lean()
        : [];
    const uplineMap = new Map(uplines.map((u) => [sid(u._id), u]));

    const networkCounts = (rootId) => {
        const counts = [0, 0, 0];
        let frontier = [rootId];
        const seen = new Set([rootId]);
        for (let level = 0; level < TREE_DEPTH; level += 1) {
            const next = [];
            for (const id of frontier) {
                for (const c of children.get(id) || []) {
                    if (seen.has(c)) continue;
                    seen.add(c);
                    next.push(c);
                }
            }
            counts[level] = next.length;
            frontier = next;
        }
        return counts;
    };

    let rows = users.map((u) => {
        const id = sid(u._id);
        const counts = networkCounts(id);
        const e = earnedBy.get(id) || { levels: [0, 0, 0], orders: 0 };
        const referralPoints = e.levels.reduce((a, b) => a + b, 0);
        const o = own.get(id) || { orders: 0, spent: 0, ownPoints: 0 };
        const upline = u.referredBy ? uplineMap.get(sid(u.referredBy)) : null;
        return {
            userId: id,
            name: u.name || 'Customer',
            phone: u.phone || '',
            referredBy: upline ? { id: sid(upline._id), name: upline.name || 'Customer', phone: upline.phone || '' } : null,
            joinedAt: u.createdAt,
            directReferrals: counts[0],
            networkSize: counts.reduce((a, b) => a + b, 0),
            levelCounts: counts,
            networkOrders: e.orders,
            referralPointsByLevel: e.levels,
            referralPoints,
            referralValue: valueOf(referralPoints, rate),
            ownOrders: o.orders,
            ownPoints: o.ownPoints,
            ownValue: valueOf(o.ownPoints, rate),
            totalPoints: referralPoints + o.ownPoints,
            totalValue: valueOf(referralPoints + o.ownPoints, rate),
        };
    });

    const search = String(query.search || '').trim().toLowerCase();
    if (search) {
        rows = rows.filter((r) => r.name.toLowerCase().includes(search) || r.phone.includes(search));
    }
    rows.sort((a, b) => b.referralPoints - a.referralPoints || b.networkSize - a.networkSize);

    const totalReferralPoints = [...earnedBy.values()].reduce((a, e) => a + e.levels.reduce((x, y) => x + y, 0), 0);
    const pointsByLevel = [0, 1, 2].map((i) => [...earnedBy.values()].reduce((a, e) => a + e.levels[i], 0));

    return {
        summary: {
            totalReferrers: referrerIds.length,
            totalReferredUsers: edges.length,
            totalReferralPoints,
            totalReferralValue: valueOf(totalReferralPoints, rate),
            pointsByLevel,
            pointsPerRupee: rate,
            levelPoints: getReferralLevelPoints(settings),
            commissionActive: settings.referralCommissionActive !== false,
        },
        referrers: rows,
    };
}

/** Referral tree (up to 3 levels) for one user, with what each person generated for the root. */
export async function getReferralTree(userId) {
    if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) throw new ValidationError('User id required');
    const rootId = sid(userId);
    const root = await FoodUser.findById(rootId).select('_id name phone referredBy createdAt').lean();
    if (!root) throw new NotFoundError('User not found');

    const settings = await getLoyaltySettings();
    const rate = Number(settings.pointsPerRupeeRedemption) || 1;
    const { children } = await loadChildrenMap();

    // Collect the nodes of the tree (BFS, cycle-safe).
    const levelOf = new Map([[rootId, 0]]);
    const order = [rootId];
    let frontier = [rootId];
    for (let level = 1; level <= TREE_DEPTH; level += 1) {
        const next = [];
        for (const id of frontier) {
            for (const c of children.get(id) || []) {
                if (levelOf.has(c)) continue;
                levelOf.set(c, level);
                next.push(c);
                order.push(c);
            }
        }
        frontier = next;
    }

    const rootObjId = new mongoose.Types.ObjectId(rootId);
    const [people, own, forRoot, byNode, upline] = await Promise.all([
        FoodUser.find({ _id: { $in: order } }).select('_id name phone createdAt referredBy').lean(),
        ownOrderStats(order),
        // What each person's delivered orders earned the root, grouped by that person.
        FoodLoyaltyTransaction.aggregate([
            { $match: { type: 'referral_earn', userId: rootObjId } },
            { $group: { _id: '$metadata.fromUserId', points: { $sum: '$points' }, orders: { $sum: 1 } } },
        ]),
        // What each person earned from their own downline (shown on their card).
        FoodLoyaltyTransaction.aggregate([
            { $match: { type: 'referral_earn', userId: { $in: order.map((x) => new mongoose.Types.ObjectId(x)) } } },
            { $group: { _id: '$userId', points: { $sum: '$points' }, orders: { $sum: 1 } } },
        ]),
        root.referredBy ? FoodUser.findById(root.referredBy).select('_id name phone').lean() : null,
    ]);

    const personMap = new Map(people.map((p) => [sid(p._id), p]));
    const forRootMap = new Map(forRoot.map((r) => [String(r._id), r]));
    const byNodeMap = new Map(byNode.map((r) => [sid(r._id), r]));

    const buildNode = (id) => {
        const p = personMap.get(id) || {};
        const o = own.get(id) || { orders: 0, spent: 0, ownPoints: 0 };
        const gen = forRootMap.get(id) || { points: 0, orders: 0 };
        const net = byNodeMap.get(id) || { points: 0, orders: 0 };
        const directKids = (children.get(id) || []).filter((c) => levelOf.get(c) === levelOf.get(id) + 1);
        return {
            userId: id,
            level: levelOf.get(id),
            name: p.name || 'Customer',
            phone: p.phone || '',
            joinedAt: p.createdAt || null,
            deliveredOrders: o.orders,
            totalSpent: o.spent,
            ownPoints: o.ownPoints,
            ownValue: valueOf(o.ownPoints, rate),
            // Points this person's delivered orders earned the ROOT user.
            earnedForRoot: gen.points,
            earnedForRootValue: valueOf(gen.points, rate),
            // Points this person earned from THEIR OWN referrals.
            networkEarned: net.points,
            networkEarnedValue: valueOf(net.points, rate),
            children: directKids.map(buildNode),
        };
    };

    const rootNode = buildNode(rootId);
    const rootNet = byNodeMap.get(rootId) || { points: 0, orders: 0 };
    const levelTotals = [0, 0, 0];
    const levelCounts = [0, 0, 0];
    for (const [id, lvl] of levelOf) {
        if (lvl < 1) continue;
        levelCounts[lvl - 1] += 1;
        levelTotals[lvl - 1] += (forRootMap.get(id)?.points) || 0;
    }

    return {
        root: { ...rootNode, referredBy: upline ? { id: sid(upline._id), name: upline.name || 'Customer', phone: upline.phone || '' } : null },
        totals: {
            networkSize: levelCounts.reduce((a, b) => a + b, 0),
            levelCounts,
            referralPoints: rootNet.points,
            referralValue: valueOf(rootNet.points, rate),
            referralOrders: rootNet.orders,
            pointsByLevel: levelTotals,
            ownPoints: rootNode.ownPoints,
            ownValue: rootNode.ownValue,
            totalPoints: rootNet.points + rootNode.ownPoints,
            totalValue: valueOf(rootNet.points + rootNode.ownPoints, rate),
            pointsPerRupee: rate,
            levelPoints: getReferralLevelPoints(settings),
        },
    };
}
