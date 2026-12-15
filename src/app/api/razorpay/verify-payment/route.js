import { NextResponse } from 'next/server';
import crypto from 'crypto';

function timingSafeHexEquals(expectedHex, providedHex) {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') {
    return false;
  }
  if (expectedHex.length !== providedHex.length || !/^[0-9a-f]+$/i.test(providedHex)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(providedHex, 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function POST(request) {
  try {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return NextResponse.json(
        { success: false, error: 'Payment gateway is not configured' },
        { status: 503 }
      );
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = await request.json();

    if (
      typeof razorpay_order_id !== 'string' ||
      typeof razorpay_payment_id !== 'string' ||
      typeof razorpay_signature !== 'string' ||
      !razorpay_order_id.trim() ||
      !razorpay_payment_id.trim() ||
      !razorpay_signature.trim()
    ) {
      return NextResponse.json(
        { success: false, error: 'Missing required payment parameters' },
        { status: 400 }
      );
    }

    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const isSignatureValid = timingSafeHexEquals(expectedSignature, razorpay_signature);

    if (!isSignatureValid) {
      return NextResponse.json(
        { success: false, error: 'Invalid payment signature verification' },
        { status: 400 }
      );
    }

    // Verify payment status and order binding directly with Razorpay API
    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const paymentRes = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpay_payment_id)}`,
      {
        method: 'GET',
        headers: {
          Authorization: authHeader,
        },
      }
    );

    if (!paymentRes.ok) {
      return NextResponse.json(
        { success: false, error: 'Unable to confirm payment with payment provider' },
        { status: 400 }
      );
    }

    const paymentData = await paymentRes.json();
    const validStatus = paymentData.status === 'captured' || paymentData.status === 'authorized';
    if (!validStatus || paymentData.order_id !== razorpay_order_id) {
      return NextResponse.json(
        { success: false, error: 'Payment is not confirmed for this order' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Payment verified successfully',
      paymentId: razorpay_payment_id,
      paymentUrl: `https://dashboard.razorpay.com/app/payments/${encodeURIComponent(razorpay_payment_id)}`,
    });
  } catch (error) {
    console.error('Razorpay verification error:', error);
    return NextResponse.json(
      { success: false, error: 'Payment verification failed' },
      { status: 500 }
    );
  }
}
