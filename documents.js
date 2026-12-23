"use strict";

const zlib = require("node:zlib");

// A .docx file is a ZIP archive; the text lives in word/document.xml.
function docxText(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("Not a ZIP file");
  let offset = buffer.readUInt32LE(end + 16);
  for (let entry = buffer.readUInt16LE(end + 10); entry > 0; entry -= 1) {
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === "word/document.xml") {
      const local = buffer.readUInt32LE(offset + 42);
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      const xml = (method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 }) : data).toString("utf8");
      const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
      return xml.replace(/<\/w:p>|<w:br\/>/g, "\n").replace(/<w:tab\/>/g, "\t").replace(/<[^>]+>/g, "")
        .replace(/&(amp|lt|gt|quot|apos);/g, (match, key) => entities[key]).trim();
    }
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  throw new Error("No document text");
}

module.exports = { docxText };
