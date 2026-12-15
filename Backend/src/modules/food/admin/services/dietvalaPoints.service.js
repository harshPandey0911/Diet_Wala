import mongoose from 'mongoose';
import { FoodOrder } from '../../orders/models/order.model.js';
import { getDateRangeByPeriod } from './admin.service.js';

const num = (path) => ({ $ifNull: [path, 0] });
const DELIVERED = { $eq: ['$orderStatus', 'delivered'] };
const CANCELLED = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin', 'dead'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Dashboard for orders where the customer redeemed Dietvala points.
 *
 * Money rules (same as the order ledger, see foodTransaction.service.js):
 *  - the points discount is paid by the platform (admin), never by the restaurant;
 *  - the restaurant is paid its full share (`amounts.restaurantShare`) and the rider is paid in full.
 * Money figures count delivered orders only, like the main dashboard.
 */
export async function getDietvalaPointDashboard(query = {}) {
    const range = getDateRangeByPeriod(query.period);
    const zoneId = query.zoneId && mongoose.Types.ObjectId.isValid(query.zoneId)
        ? new mongoose.Types.ObjectId(query.zoneId)
        : null;

    const match = {
        $or: [
            { 'payment.method': { $in: ['cash', 'wallet'] } },
            { 'payment.status': { $in: ['paid', 'authorized', 'captured', 'settled', 'refunded'] } },
        ],
        'pricing.pointsDiscount': { $gt: 0 },
    };
    if (range) match.createdAt = { $gte: range.start, $lte: range.end };
    if (zoneId) match.zoneId = zoneId;

    const money = (expr) => ({ $sum: { $cond: [DELIVERED, expr, 0] } });

    const txLookup = [
        {
            $lookup: {
                from: 'food_transactions',
                localField: '_id',
                foreignField: 'orderId',
                as: 'tx',
            },
        },
        { $addFields: { tx: { $arrayElemAt: ['$tx', 0] } } },
    ];

    // Platform margin before the points discount, then after it (unclamped, can go negative).
    const marginBeforePoints = {
        $subtract: [
            {
                $add: [
                    num('$pricing.deliveryFee'),
                    num('$pricing.platformFee'),
                    num('$pricing.restaurantCommission'),
                    num('$pricing.gstOnItem'),
                    num('$pricing.paymentGatewayFee'),
                    num('$pricing.tcs'),
                    num('$pricing.markupAmount'),
                ],
            },
            { $add: [num('$riderEarning'), num('$pricing.discount')] },
        ],
    };

    const [totalsAgg, recent, foodsAgg] = await Promise.all([
        FoodOrder.aggregate([
            { $match: match },
            ...txLookup,
            {
                $group: {
                    _id: null,
                    totalOrders: { $sum: 1 },
                    deliveredOrders: { $sum: { $cond: [DELIVERED, 1, 0] } },
                    cancelledOrders: { $sum: { $cond: [{ $in: ['$orderStatus', CANCELLED] }, 1, 0] } },
                    pendingOrders: {
                        $sum: {
                            $cond: [
                                { $in: ['$orderStatus', ['created', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up']] },
                                1,
                                0,
                            ],
                        },
                    },
                    pointsRedeemed: money(num('$loyalty.pointsRedeemed')),
                    pointsDiscount: money(num('$pricing.pointsDiscount')),
                    itemSubtotal: money(num('$pricing.subtotal')),
                    markup: money(num('$pricing.markupAmount')),
                    tax: money(num('$pricing.tax')),
                    deliveryFee: money(num('$pricing.deliveryFee')),
                    platformFee: money(num('$pricing.platformFee')),
                    packagingFee: money(num('$pricing.packagingFee')),
                    couponDiscount: money(num('$pricing.discount')),
                    orderValueBeforePoints: money({
                        $add: [num('$pricing.total'), num('$pricing.pointsDiscount')],
                    }),
                    customerPaid: money(num('$pricing.total')),
                    restaurantCommission: money(num('$pricing.restaurantCommission')),
                    restaurantPayout: money(num('$tx.amounts.restaurantShare')),
                    riderPayout: money(num('$riderEarning')),
                    adminMarginBeforePoints: money(marginBeforePoints),
                    adminNetAfterPoints: money({
                        $subtract: [marginBeforePoints, num('$pricing.pointsDiscount')],
                    }),
                },
            },
        ]),
        FoodOrder.aggregate([
            { $match: match },
            { $sort: { createdAt: -1 } },
            { $limit: 25 },
            ...txLookup,
            {
                $lookup: { from: 'food_users', localField: 'userId', foreignField: '_id', as: 'user' },
            },
            {
                $lookup: { from: 'food_restaurants', localField: 'restaurantId', foreignField: '_id', as: 'restaurant' },
            },
            {
                $project: {
                    _id: 1,
                    orderId: 1,
                    orderStatus: 1,
                    createdAt: 1,
                    customer: { $ifNull: [{ $arrayElemAt: ['$user.name', 0] }, { $arrayElemAt: ['$user.phone', 0] }] },
                    restaurant: { $arrayElemAt: ['$restaurant.restaurantName', 0] },
                    pointsRedeemed: num('$loyalty.pointsRedeemed'),
                    pointsDiscount: num('$pricing.pointsDiscount'),
                    customerPaid: num('$pricing.total'),
                    restaurantPayout: num('$tx.amounts.restaurantShare'),
                    riderPayout: num('$riderEarning'),
                    adminNetAfterPoints: { $subtract: [marginBeforePoints, num('$pricing.pointsDiscount')] },
                },
            },
        ]),
        // Dietvala food: items sold through point orders only (delivered), never mixed with the main dashboard.
        FoodOrder.aggregate([
            { $match: { ...match, orderStatus: 'delivered' } },
            { $unwind: '$items' },
            {
                $group: {
                    _id: { itemId: '$items.itemId', name: '$items.name', variantName: { $ifNull: ['$items.variantName', ''] }, restaurantId: '$restaurantId' },
                    orders: { $addToSet: '$_id' },
                    quantity: { $sum: '$items.quantity' },
                    amount: { $sum: { $multiply: [num('$items.price'), num('$items.quantity')] } },
                    image: { $first: '$items.image' },
                    isVeg: { $first: '$items.isVeg' },
                    lastOrderedAt: { $max: '$createdAt' },
                },
            },
            { $sort: { quantity: -1, amount: -1 } },
            { $limit: 200 },
            { $lookup: { from: 'food_restaurants', localField: '_id.restaurantId', foreignField: '_id', as: 'restaurant' } },
            {
                $project: {
                    _id: 0,
                    itemId: '$_id.itemId',
                    name: '$_id.name',
                    variantName: '$_id.variantName',
                    restaurant: { $arrayElemAt: ['$restaurant.restaurantName', 0] },
                    orders: { $size: '$orders' },
                    quantity: 1,
                    amount: 1,
                    image: 1,
                    isVeg: 1,
                    lastOrderedAt: 1,
                },
            },
        ]),
    ]);

    const t = totalsAgg[0] || {};
    const out = {};
    for (const [k, v] of Object.entries(t)) out[k] = k === '_id' ? undefined : (k.endsWith('Orders') || k === 'totalOrders' ? v : round2(v));
    delete out._id;

    return {
        summary: {
            totalOrders: out.totalOrders || 0,
            deliveredOrders: out.deliveredOrders || 0,
            cancelledOrders: out.cancelledOrders || 0,
            pendingOrders: out.pendingOrders || 0,
        },
        // Full calculation for delivered orders.
        calculation: {
            pointsRedeemed: out.pointsRedeemed || 0,
            orderValueBeforePoints: out.orderValueBeforePoints || 0,
            pointsDiscount: out.pointsDiscount || 0, // borne by admin
            customerPaid: out.customerPaid || 0,
            itemSubtotal: out.itemSubtotal || 0,
            markup: out.markup || 0,
            tax: out.tax || 0,
            deliveryFee: out.deliveryFee || 0,
            platformFee: out.platformFee || 0,
            packagingFee: out.packagingFee || 0,
            couponDiscount: out.couponDiscount || 0,
            restaurantCommission: out.restaurantCommission || 0,
            restaurantPayout: out.restaurantPayout || 0, // always full
            riderPayout: out.riderPayout || 0,
            adminMarginBeforePoints: out.adminMarginBeforePoints || 0,
            adminNetAfterPoints: out.adminNetAfterPoints || 0,
        },
        foods: {
            totalItems: foodsAgg.length,
            totalQuantity: foodsAgg.reduce((a, f) => a + (f.quantity || 0), 0),
            totalAmount: round2(foodsAgg.reduce((a, f) => a + (f.amount || 0), 0)),
            items: foodsAgg.map((f) => ({ ...f, amount: round2(f.amount) })),
        },
        recentOrders: recent.map((r) => ({
            ...r,
            id: String(r._id),
            adminNetAfterPoints: round2(r.adminNetAfterPoints),
        })),
    };
}
