import { NextResponse } from 'next/server';
import _db from '../../../lib/utils/db';
import File from '../../../../models/File.model';
import { uploadFile, sanitizeFileSlug } from '../../../lib/utils/upload';

await _db();

const CATEGORY_RULES = {
  resume: {
    allowedExtensions: new Set(['pdf', 'doc', 'docx']),
    maxBytes: 10 * 1024 * 1024, // 10 MB
  },
  payment: {
    allowedExtensions: new Set(['jpg', 'jpeg', 'png', 'webp', 'pdf']),
    maxBytes: 10 * 1024 * 1024, // 10 MB
  },
  'products-video': {
    allowedExtensions: new Set(['mp4', 'webm']),
    maxBytes: 500 * 1024 * 1024, // 500 MB
  },
  'products-thumbnail': {
    allowedExtensions: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp']),
    maxBytes: 10 * 1024 * 1024, // 10 MB
  },
  social: {
    allowedExtensions: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp']),
    maxBytes: 10 * 1024 * 1024, // 10 MB
  },
  other: {
    allowedExtensions: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf']),
    maxBytes: 10 * 1024 * 1024, // 10 MB
  },
};

export async function POST(request) {
  try {
    const formData = await request.formData();
    const file = formData.get('file');
    const rawCategory = formData.get('category');

    const requestedCategory =
      typeof rawCategory === 'string' && rawCategory.trim() ? rawCategory.trim().toLowerCase() : 'other';

    if (!Object.prototype.hasOwnProperty.call(CATEGORY_RULES, requestedCategory)) {
      return NextResponse.json(
        { success: false, error: 'Invalid upload category' },
        { status: 400 }
      );
    }

    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json(
        { success: false, error: 'No file uploaded' },
        { status: 400 }
      );
    }

    const rules = CATEGORY_RULES[requestedCategory];
    if (file.size <= 0 || file.size > rules.maxBytes) {
      return NextResponse.json(
        {
          success: false,
          error: `File size must be between 1 byte and ${Math.round(rules.maxBytes / (1024 * 1024))}MB`,
        },
        { status: 400 }
      );
    }

    const rawOriginalName = typeof file.name === 'string' ? file.name : 'file';
    const originalExtension = rawOriginalName.includes('.')
      ? rawOriginalName.split('.').pop().toLowerCase().trim()
      : '';

    if (!originalExtension || !rules.allowedExtensions.has(originalExtension)) {
      return NextResponse.json(
        { success: false, error: 'File type is not allowed for this upload category' },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    const timestamp = Date.now();
    const safeCategory = sanitizeFileSlug(requestedCategory, 'other');
    const originalName = sanitizeFileSlug(rawOriginalName.replace(/\.[^.]+$/, ''), 'file') + `.${originalExtension}`;
    const fileNameWithoutExt = `${safeCategory}-${timestamp}`;

    const fileUrl = await uploadFile(buffer, fileNameWithoutExt, file.type, originalExtension);

    if (!fileUrl) {
      return NextResponse.json(
        { success: false, error: 'Invalid or unsupported file content' },
        { status: 400 }
      );
    }

    const fileName = fileUrl.split('/').pop();

    const fileRecord = await File.create({
      fileName,
      originalName,
      fileUrl,
      fileType: file.type,
      fileSize: file.size,
      category: safeCategory,
    });

    return NextResponse.json({
      success: true,
      data: {
        url: fileUrl,
        fileName,
        fileId: fileRecord._id,
      },
    });
  } catch (error) {
    console.error('Upload error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to upload file' },
      { status: 500 }
    );
  }
}
