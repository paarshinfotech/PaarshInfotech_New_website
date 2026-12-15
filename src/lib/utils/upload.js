import path from "path";
import fs from "fs";
import crypto from "crypto";

// Auto-detect environment
const IS_PRODUCTION = process.env.NODE_ENV === "production";

// Define upload directories
const LOCAL_UPLOAD_DIR = path.join(process.cwd(), "public/uploads");
const VPS_UPLOAD_DIR = "/root/Paarsh-Infotech/uploads";

// Define base URLs
const LOCAL_BASE_URL = "/uploads/";
const VPS_BASE_URL = "https://paarshinfotech.com/Paarsh-Infotech/uploads/";

// Automatically pick the right config based on environment
const UPLOAD_DIR = path.resolve(
  process.env.UPLOAD_DIR || (IS_PRODUCTION ? VPS_UPLOAD_DIR : LOCAL_UPLOAD_DIR)
);
const BASE_URL = process.env.UPLOAD_BASE_URL || (IS_PRODUCTION ? VPS_BASE_URL : LOCAL_BASE_URL);

// Ensure the upload directory exists
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

/**
 * Strict allowlist of permitted MIME types to safe extensions.
 * Explicitly excludes SVG, AVIF, HTML, XML, and executable script formats.
 */
const ALLOWED_MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

const ALLOWED_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "pdf",
  "doc",
  "docx",
  "mp4",
  "webm",
  "mp3",
  "wav",
]);

const DISALLOWED_FTYP_BRANDS = new Set([
  "avif",
  "avis",
  "heic",
  "heix",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
]);

const MAX_DEFAULT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_VIDEO_FILE_BYTES = 500 * 1024 * 1024; // 500 MB
const MAX_BASE64_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_BASE64_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB

/**
 * Sanitizes a user-supplied filename stem/prefix into a safe single-segment slug.
 */
export function sanitizeFileSlug(input, fallback = "upload") {
  if (typeof input !== "string") return fallback;
  const cleaned = input
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Validates that a buffer's leading magic bytes match the expected file extension.
 */
function matchesMagicBytes(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;

  switch (ext) {
    case "jpg":
    case "jpeg":
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case "png":
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case "gif":
      return (
        buffer.length >= 6 &&
        buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38
      );
    case "webp":
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP"
      );
    case "pdf":
      return buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    case "docx":
      return (
        buffer[0] === 0x50 &&
        buffer[1] === 0x4b &&
        (buffer[2] === 0x03 || buffer[2] === 0x05) &&
        (buffer[3] === 0x04 || buffer[3] === 0x06)
      );
    case "doc":
      return (
        buffer.length >= 8 &&
        buffer[0] === 0xd0 &&
        buffer[1] === 0xcf &&
        buffer[2] === 0x11 &&
        buffer[3] === 0xe0 &&
        buffer[4] === 0xa1 &&
        buffer[5] === 0xb1 &&
        buffer[6] === 0x1a &&
        buffer[7] === 0xe1
      );
    case "mp4": {
      if (buffer.length < 12) return false;
      if (buffer.subarray(4, 8).toString("ascii") !== "ftyp") return false;
      const majorBrand = buffer.subarray(8, 12).toString("ascii").toLowerCase();
      if (DISALLOWED_FTYP_BRANDS.has(majorBrand)) return false;
      const headerSlice = buffer.subarray(0, Math.min(buffer.length, 32)).toString("ascii").toLowerCase();
      for (const blocked of DISALLOWED_FTYP_BRANDS) {
        if (headerSlice.includes(blocked)) return false;
      }
      return true;
    }
    case "webm":
      return (
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    case "mp3":
      return (
        buffer.subarray(0, 3).toString("ascii") === "ID3" ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      );
    case "wav":
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WAVE"
      );
    default:
      return false;
  }
}

/**
 * Resolves a filename inside UPLOAD_DIR and guarantees it cannot escape UPLOAD_DIR.
 */
function resolveSafeUploadPath(fileName) {
  if (!fileName || typeof fileName !== "string") {
    throw new Error("Invalid file name");
  }
  const baseName = path.basename(fileName);
  if (
    baseName !== fileName ||
    baseName === "." ||
    baseName === ".." ||
    baseName.includes("/") ||
    baseName.includes("\\") ||
    baseName.includes("\0")
  ) {
    throw new Error("Path traversal detected in file name");
  }
  const resolvedPath = path.resolve(UPLOAD_DIR, baseName);
  if (!resolvedPath.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error("Resolved upload path escapes upload directory");
  }
  return resolvedPath;
}

/**
 * Uploads a file buffer safely and returns its URL.
 * @param {Buffer} buffer - The file buffer
 * @param {string} fileName - Prefix/label for the uploaded file (without extension)
 * @param {string} mimeType - The file's MIME type
 * @param {string} [originalExtension] - Optional original file extension
 * @returns {Promise<string|null>} - Public URL of the uploaded file or null on failure
 */
export async function uploadFile(buffer, fileName, mimeType, originalExtension) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return null;
    }

    const normalizedMime = typeof mimeType === "string" ? mimeType.split(";")[0].trim().toLowerCase() : "";
    const normalizedExt =
      typeof originalExtension === "string"
        ? originalExtension.trim().toLowerCase().replace(/^\./, "")
        : "";

    let extension = ALLOWED_MIME_TO_EXT[normalizedMime] || "";
    if (!extension && normalizedExt && ALLOWED_EXTENSIONS.has(normalizedExt)) {
      extension = normalizedExt === "jpeg" ? "jpg" : normalizedExt;
    }
    if (!extension || !ALLOWED_EXTENSIONS.has(extension)) {
      console.error("Rejected disallowed upload type:", { mimeType, originalExtension });
      return null;
    }

    const isVideo = extension === "mp4" || extension === "webm";
    const maxBytes = isVideo ? MAX_VIDEO_FILE_BYTES : MAX_DEFAULT_FILE_BYTES;
    if (buffer.length > maxBytes) {
      console.error("Rejected oversized upload:", buffer.length);
      return null;
    }

    if (!matchesMagicBytes(buffer, extension)) {
      console.error("Rejected upload with mismatched magic bytes for extension:", extension);
      return null;
    }

    const safeStem = sanitizeFileSlug(fileName, "file");
    const uniqueSuffix = crypto.randomBytes(6).toString("hex");
    const fullFileName = `${safeStem}-${uniqueSuffix}.${extension}`;
    const filePath = resolveSafeUploadPath(fullFileName);

    // Use exclusive write flag 'wx' so existing files can never be overwritten
    fs.writeFileSync(filePath, buffer, { flag: "wx" });

    return `${BASE_URL}${fullFileName}`;
  } catch (error) {
    console.error("File upload error:", error);
    return null;
  }
}

/**
 * Uploads a base64 encoded file safely.
 * @param {string} base64String - Base64 data URI
 * @param {string} fileName - Prefix/label for the uploaded file (without extension)
 * @returns {Promise<string|null>} - Public URL of the uploaded file or null on failure
 */
export async function uploadBase64(base64String, fileName) {
  try {
    if (typeof base64String !== "string") {
      return null;
    }

    const match = base64String.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!match) {
      console.error("Invalid Base64 data URI format.");
      return null;
    }

    const mimeType = match[1].toLowerCase();
    const base64Data = match[2];

    const extension = ALLOWED_MIME_TO_EXT[mimeType];
    const allowedBase64Exts = new Set(["jpg", "png", "gif", "webp", "mp4", "webm"]);
    if (!extension || !allowedBase64Exts.has(extension)) {
      console.error("Rejected disallowed base64 MIME type:", mimeType);
      return null;
    }

    const buffer = Buffer.from(base64Data, "base64");
    if (buffer.length === 0) {
      return null;
    }

    const isVideo = extension === "mp4" || extension === "webm";
    const maxBytes = isVideo ? MAX_BASE64_VIDEO_BYTES : MAX_BASE64_IMAGE_BYTES;
    if (buffer.length > maxBytes) {
      console.error("Rejected oversized base64 upload:", buffer.length);
      return null;
    }

    if (!matchesMagicBytes(buffer, extension)) {
      console.error("Rejected base64 upload with mismatched magic bytes for:", mimeType);
      return null;
    }

    const safeStem = sanitizeFileSlug(fileName, "upload");
    const uniqueSuffix = crypto.randomBytes(6).toString("hex");
    const fullFileName = `${Date.now()}-${safeStem}-${uniqueSuffix}.${extension}`;
    const filePath = resolveSafeUploadPath(fullFileName);

    fs.writeFileSync(filePath, buffer, { flag: "wx" });

    return `${BASE_URL}${fullFileName}`;
  } catch (error) {
    console.error("File upload error:", error);
    return null;
  }
}

/**
 * Deletes a file safely from the upload directory.
 * @param {string} fileUrl - The URL of the file to delete
 * @returns {Promise<boolean>} - True if deletion was successful
 */
export async function deleteFile(fileUrl) {
  try {
    if (!fileUrl || typeof fileUrl !== "string") {
      return false;
    }

    const cleanedUrl = fileUrl.split("?")[0].split("#")[0];
    const rawName = cleanedUrl.split("/").pop();
    if (!rawName) {
      return false;
    }

    const filePath = resolveSafeUploadPath(rawName);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch (error) {
    console.error("File deletion error:", error);
    return false;
  }
}
