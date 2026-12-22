// Copies the browser libraries the site uses into public/vendor (run after `npm install` when upgrading them).
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const files = {
  'jsQR.js': 'node_modules/jsqr/dist/jsQR.js',                         // reads the QR code on scanned sheets
  'qrcode.js': 'node_modules/qrcode-generator/qrcode.js',               // draws the QR code on printed sheets
  'pdf.min.js': 'node_modules/pdfjs-dist/legacy/build/pdf.min.js',      // opens PDFs from a scanner
  'pdf.worker.min.js': 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js',
  'xlsx.full.min.js': 'node_modules/xlsx/dist/xlsx.full.min.js',        // reads Excel files on Import
};
fs.mkdirSync(path.join(root, 'public/vendor'), { recursive: true });
for (const [name, src] of Object.entries(files)) fs.copyFileSync(path.join(root, src), path.join(root, 'public/vendor', name));
console.log('Copied', Object.keys(files).join(', '));
