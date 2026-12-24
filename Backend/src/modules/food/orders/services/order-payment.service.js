import mongoose from 'mongoose';
import { FoodOrder } from '../models/order.model.js';
import { FoodTransaction } from '../models/foodTransaction.model.js';
import {
  ValidationError,
  ForbiddenError,
  NotFoundError,
} from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';
import {
  createRazorpayQrCode,
  extractCleanQrFromUrl,
  fetchRazorpayQrCode,
  fetchRazorpayQrPayments,
  fetchRazorpayPaymentLink,
  isRazorpayConfigured,
  assertRazorpayEnabled,
} from '../helpers/razorpay.helper.js';
import * as foodTransactionService from './foodTransaction.service.js';
import {
  buildOrderIdentityFilter,
  enqueueOrderEvent,
} from './order.helpers.js';

export async function syncRazorpayQrPayment(orderDoc) {
  // Phase 2: avoid relying on FoodOrder.payment as the source of truth.
  const tx = await FoodTransaction.findOne({ orderId: orderDoc?._id }).lean();
  const payment = tx?.payment || orderDoc?.payment || null;
  if (!payment) return null;
  if (payment.method !== 'razorpay_qr') return payment;
  if (payment.status === 'paid') return payment;
  if (!isRazorpayConfigured()) return payment;

  const qrId = payment?.qr?.qrId;
  if (qrId) {
    let qr;
    try {
      qr = await fetchRazorpayQrCode(qrId);
    } catch (error) {
      logger.warn(
        `Razorpay QR fetch failed for ${qrId}: ${error?.message || error}`,
      );
      return payment;
    }

    const qrStatus = String(qr?.status || '').toLowerCase();
    const closeReason = String(qr?.close_reason || '').toLowerCase();
    const receivedCount = Number(qr?.payments_count_received || 0);
    const receivedPaise = Number(qr?.payments_amount_received || 0);

    let capturedPaymentId = null;
    if (receivedCount > 0 || receivedPaise > 0) {
      try {
        const qrPayments = await fetchRazorpayQrPayments(qrId);
        const items = Array.isArray(qrPayments?.items) ? qrPayments.items : [];
        const paidItem = items.find((p) =>
          ['captured', 'authorized'].includes(String(p?.status || '').toLowerCase()),
        );
        if (paidItem?.id) {
          capturedPaymentId = String(paidItem.id);
        }
      } catch (err) {
        logger.warn(`Razorpay QR payments fetch failed for ${qrId}: ${err?.message || err}`);
      }
    }

    const isPaid =
      Boolean(capturedPaymentId) ||
      (qrStatus === 'closed' && closeReason === 'paid') ||
      receivedCount > 0;
    const isFailed =
      !isPaid &&
      qrStatus === 'closed' &&
      ['expired', 'on_demand'].includes(closeReason);

    const updateSet = {
      'payment.qr.status': qrStatus || 'active',
      'payment.status': isPaid
        ? 'paid'
        : isFailed
          ? 'failed'
          : (payment.status || 'pending_qr'),
    };
    if (capturedPaymentId) {
      updateSet['payment.razorpay.paymentId'] = capturedPaymentId;
    }

    await FoodTransaction.updateOne(
      { orderId: orderDoc?._id },
      { $set: updateSet },
    );

    const updatedTx = await FoodTransaction.findOne({ orderId: orderDoc?._id }).lean();
    return updatedTx?.payment || payment;
  }

  // Legacy fallback for any in-flight orders created with Razorpay Payment Link
  const paymentLinkId = payment?.qr?.paymentLinkId;
  if (!paymentLinkId) return payment;

  let link;
  try {
    link = await fetchRazorpayPaymentLink(paymentLinkId);
  } catch (error) {
    logger.warn(
      `Razorpay payment-link fetch failed for ${paymentLinkId}: ${
        error?.message || error
      }`,
    );
    return payment;
  }

  const linkStatus = String(link?.status || '').toLowerCase();
  if (!linkStatus) return payment;

  // Write back to FoodTransaction (ledger) only.
  await FoodTransaction.updateOne(
    { orderId: orderDoc?._id },
    {
      $set: {
        'payment.qr.status': linkStatus,
        'payment.status': ['paid', 'captured', 'authorized'].includes(linkStatus)
          ? 'paid'
          : ['expired', 'cancelled', 'canceled', 'failed'].includes(linkStatus)
            ? 'failed'
            : (payment.status || 'pending_qr'),
      },
    },
  );

  const updatedTx = await FoodTransaction.findOne({ orderId: orderDoc?._id }).lean();
  return updatedTx?.payment || payment;
}

export async function createCollectQr(
  orderId,
  deliveryPartnerId,
  customerInfo = {},
) {
  const query = mongoose.Types.ObjectId.isValid(orderId)
    ? { _id: orderId }
    : { orderId };

  const order = await FoodOrder.findOne(query)
    .populate('userId', 'name email phone')
    .lean();

  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }
  const tx = await FoodTransaction.findOne({ orderId: order._id }).lean();
  const payment = tx?.payment || order.payment || {};
  if (payment.method !== 'cash' && payment.status === 'paid') {
    throw new ValidationError('Order already paid');
  }

  const amountDue = payment.amountDue ?? tx?.pricing?.total ?? order.pricing?.total ?? 0;
  if (amountDue < 1) throw new ValidationError('No amount due');
  await assertRazorpayEnabled();
  if (!isRazorpayConfigured()) {
    throw new ValidationError('QR payment not configured');
  }

  const orderRef = order.orderId || order._id.toString();
  const closeBy = Math.floor(Date.now() / 1000) + 30 * 60;
  const qr = await createRazorpayQrCode({
    amountPaise: Math.round(amountDue * 100),
    name: `Order ${orderRef}`,
    description: `Order ${orderRef} - COD collect`,
    orderId: order._id.toString(),
    closeBy,
  });

  // Phase 2: write QR collection state into FoodTransaction only.
  await FoodTransaction.updateOne(
    { orderId: order._id },
    {
      $set: {
        paymentMethod: 'razorpay_qr',
        'payment.method': 'razorpay_qr',
        'payment.status': 'pending_qr',
        'payment.qr': {
          qrId: qr.id,
          imageUrl: qr.image_url,
          paymentLinkId: '',
          shortUrl: '',
          status: qr.status || 'active',
          expiresAt: qr.close_by ? new Date(qr.close_by * 1000) : null,
        },
      },
    },
  );

  const updatedTx = await FoodTransaction.findOne({ orderId: order._id }).lean();

  if (updatedTx) {
    await foodTransactionService.updateTransactionStatus(
      order._id,
      'cod_collect_qr_created',
      {
        recordedByRole: 'DELIVERY_PARTNER',
        recordedById: deliveryPartnerId,
        note: 'COD collection QR created',
      },
    );
  }

  enqueueOrderEvent('collect_qr_created', {
    orderMongoId: String(orderId),
    orderId: order?.orderId || null,
    deliveryPartnerId,
    qrId: qr.id,
    imageUrl: qr.image_url,
    amountDue,
  });

  const cleanQr = qr?.image_url ? await extractCleanQrFromUrl(qr.image_url) : null;

  return {
    qrId: qr?.id || null,
    imageUrl: cleanQr?.qrDataUrl || qr?.image_url || null,
    shortUrl: cleanQr?.qrPayload || null,
    amount: amountDue,
    expiresAt: qr?.close_by ? new Date(qr.close_by * 1000) : null,
  };
}

export async function getPaymentStatus(orderId, deliveryPartnerId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await FoodOrder.findOne(identity).select(
    'dispatch riderEarning platformProfit',
  );
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }

  const transaction = await FoodTransaction.findOne({ orderId: order._id }).lean();
  if (transaction?.payment?.method === 'razorpay_qr') {
    await syncRazorpayQrPayment(order);
  }
  const latestHistory =
    (transaction?.history || []).sort((a, b) => (b.at || 0) - (a.at || 0))[0] ||
    null;

  return {
    payment: transaction?.payment || {},
    latestPaymentSnapshot: latestHistory,
    riderEarning: order.riderEarning ?? 0,
    platformProfit: order.platformProfit ?? 0,
    pricingTotal: transaction?.pricing?.total ?? 0,
    transactionStatus: transaction?.status ?? null,
  };
}
