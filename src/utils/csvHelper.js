const { parse } = require('csv-parse/sync');
const { AppError } = require('./validation');

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  return semis > commas ? ';' : ',';
}

function normalizeHeader(h) {
  return String(h || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

/**
 * Parses CSV buffer or string into array of normalized row objects.
 * Supports ',' and ';' delimiters and strips UTF-8 BOM.
 */
function parseCsvInput(req, label = 'CSV') {
  let rawText = '';
  if (req.file && req.file.buffer) {
    rawText = req.file.buffer.toString('utf8');
  } else if (req.body && typeof req.body.csv === 'string') {
    rawText = req.body.csv;
  } else if (typeof req.body === 'string') {
    rawText = req.body;
  }

  rawText = rawText.replace(/^\uFEFF/, '').trim();
  if (!rawText) {
    throw new AppError(400, 'EMPTY_CSV', `Berkas ${label} kosong atau tidak ditemukan.`);
  }

  const delimiter = detectDelimiter(rawText);
  let records;
  try {
    records = parse(rawText, {
      columns: (headers) => headers.map(normalizeHeader),
      delimiter,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: false,
    });
  } catch (err) {
    throw new AppError(400, 'INVALID_CSV_FORMAT', `Format ${label} tidak valid: ${err.message}`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new AppError(400, 'EMPTY_CSV_ROWS', `Berkas ${label} tidak memiliki baris data.`);
  }

  return records;
}

module.exports = { parseCsvInput };
