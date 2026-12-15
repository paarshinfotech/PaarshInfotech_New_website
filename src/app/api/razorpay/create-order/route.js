import { NextResponse } from 'next/server';

const ALLOWED_CURRENCIES = new Set(['INR']);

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

    const { amount, currency = 'INR', notes = {} } = await request.json();

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 500000) {
      return NextResponse.json(
        { success: false, error: 'A valid amount is required' },
        { status: 400 }
      );
    }

    const normalizedCurrency = typeof currency === 'string' ? currency.toUpperCase() : '';
    if (!ALLOWED_CURRENCIES.has(normalizedCurrency)) {
      return NextResponse.json(
        { success: false, error: 'Unsupported currency' },
        { status: 400 }
      );
    }

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        amount: Math.round(parsedAmount * 100), // Razorpay accepts amount in paise (100 paise = 1 INR)
        currency: normalizedCurrency,
        receipt: `receipt_${Date.now()}`,
        notes: notes && typeof notes === 'object' ? notes : {},
      }),
    });

    const orderData = await response.json();

    if (!response.ok) {
      throw new Error(orderData.error?.description || 'Failed to create Razorpay order');
    }

    return NextResponse.json({
      success: true,
      order: orderData,
      keyId,
    });
  } catch (error) {
    console.error('Razorpay order error:', error);
    return NextResponse.json(
      { success: false, error: 'Order creation failed' },
      { status: 500 }
    );
  }
}
