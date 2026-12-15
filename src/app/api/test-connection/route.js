import { NextResponse } from 'next/server';
import _db from '../../../lib/utils/db';
import { requireAdmin } from '../../../lib/utils/auth';

export async function GET(request) {
  const unauthorized = await requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    await _db();
    return NextResponse.json({ message: 'Database connected successfully!' }, { status: 200 });
  } catch (error) {
    console.error('Database connection failed:', error);
    return NextResponse.json({ message: 'Database connection failed.' }, { status: 500 });
  }
}
