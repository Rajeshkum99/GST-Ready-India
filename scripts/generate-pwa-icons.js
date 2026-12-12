import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const publicDir = path.resolve('public');
if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}

// 1. Create Brand SVG icon
const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a" />
      <stop offset="50%" stop-color="#1e293b" />
      <stop offset="100%" stop-color="#0f172a" />
    </linearGradient>
    <linearGradient id="glass1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6366f1" stop-opacity="0.85" />
      <stop offset="100%" stop-color="#3b82f6" stop-opacity="0.65" />
    </linearGradient>
    <linearGradient id="glass2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.9" />
      <stop offset="100%" stop-color="#06b6d4" stop-opacity="0.7" />
    </linearGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="16" result="blur" />
      <feComposite in="SourceGraphic" in2="blur" operator="over" />
    </filter>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)" />
  <!-- Glass accent diamond & ledger plates -->
  <rect x="96" y="96" width="320" height="320" rx="48" fill="#ffffff" fill-opacity="0.08" stroke="#ffffff" stroke-opacity="0.2" stroke-width="4" />
  <rect x="136" y="136" width="240" height="240" rx="36" fill="url(#glass1)" fill-opacity="0.4" stroke="#ffffff" stroke-opacity="0.3" stroke-width="3" filter="url(#glow)" />
  <!-- G & ₹ Emblem stylized glyph -->
  <path d="M 180 200 L 332 200 M 180 240 L 300 240 M 180 200 L 180 310 C 180 340 220 345 256 345 C 310 345 332 320 332 280 L 256 280" 
        stroke="#ffffff" stroke-width="28" stroke-linecap="round" stroke-linejoin="round" fill="none" />
  <circle cx="360" cy="152" r="16" fill="url(#glass2)" />
</svg>`;

fs.writeFileSync(path.join(publicDir, 'icon.svg'), svgContent, 'utf-8');

// Function to generate raw uncompressed PNG with pure Node.js
function createPngBuffer(width, height, isMaskable = false) {
  // RGBA buffer with scanline filters
  const rowBytes = width * 4;
  const rawData = Buffer.alloc((rowBytes + 1) * height);

  const cx = width / 2;
  const cy = height / 2;
  const radius = width * (isMaskable ? 0.38 : 0.42);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * (rowBytes + 1);
    rawData[rowOffset] = 0; // Filter byte: None

    for (let x = 0; x < width; x++) {
      const pixelOffset = rowOffset + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (isMaskable) {
        // Full bleed background for Android maskable safe-zone
        // Slate background with centered glowing indigo emblem
        if (dist < radius) {
          // Inner icon
          const factor = (x + y) / (width + height);
          rawData[pixelOffset] = Math.round(99 + factor * 50);     // R (Indigo)
          rawData[pixelOffset + 1] = Math.round(102 + factor * 60); // G
          rawData[pixelOffset + 2] = 241;                           // B
          rawData[pixelOffset + 3] = 255;                           // A
        } else {
          // Background #0f172a
          rawData[pixelOffset] = 15;
          rawData[pixelOffset + 1] = 23;
          rawData[pixelOffset + 2] = 42;
          rawData[pixelOffset + 3] = 255;
        }
      } else {
        // Rounded squircle / circular icon
        const cornerRadius = width * 0.22;
        // Check rounded rect distance
        const qx = Math.abs(x - cx) - (cx - cornerRadius);
        const qy = Math.abs(y - cy) - (cy - cornerRadius);
        const outsideDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);

        if (outsideDist <= cornerRadius) {
          if (dist < radius * 0.75) {
            // Indigo gradient
            rawData[pixelOffset] = 99;
            rawData[pixelOffset + 1] = 102;
            rawData[pixelOffset + 2] = 241;
            rawData[pixelOffset + 3] = 255;
          } else {
            // Dark slate #0f172a
            rawData[pixelOffset] = 15;
            rawData[pixelOffset + 1] = 23;
            rawData[pixelOffset + 2] = 42;
            rawData[pixelOffset + 3] = 255;
          }
        } else {
          // Transparent outside squircle
          rawData[pixelOffset] = 0;
          rawData[pixelOffset + 1] = 0;
          rawData[pixelOffset + 2] = 0;
          rawData[pixelOffset + 3] = 0;
        }
      }
    }
  }

  const compressed = zlib.deflateSync(rawData, { level: 9 });

  // CRC32 implementation for PNG chunks
  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }

  function makeChunk(type, data) {
    const len = data.length;
    const buf = Buffer.alloc(12 + len);
    buf.writeUInt32BE(len, 0);
    buf.write(type, 4, 4, 'ascii');
    data.copy(buf, 8);
    const crcVal = crc32(buf.subarray(4, 8 + len));
    buf.writeUInt32BE(crcVal, 8 + len);
    return buf;
  }

  // PNG Signature
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdrChunk = makeChunk('IHDR', ihdrData);

  // IDAT chunk
  const idatChunk = makeChunk('IDAT', compressed);

  // IEND chunk
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

// Generate the required icon files
const icon192 = createPngBuffer(192, 192, false);
fs.writeFileSync(path.join(publicDir, 'pwa-192x192.png'), icon192);

const icon512 = createPngBuffer(512, 512, false);
fs.writeFileSync(path.join(publicDir, 'pwa-512x512.png'), icon512);

const iconMaskable512 = createPngBuffer(512, 512, true);
fs.writeFileSync(path.join(publicDir, 'pwa-maskable-512x512.png'), iconMaskable512);

const appleIcon = createPngBuffer(180, 180, false);
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), appleIcon);

// Favicon ico
fs.writeFileSync(path.join(publicDir, 'favicon.ico'), icon192);

console.log('Successfully generated PWA icon assets in public/');
