import fs from 'node:fs/promises';
import path from 'node:path';

const BOM = '\uFEFF';

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

function displayDate(yyyymmdd) {
  const s = String(yyyymmdd ?? '');
  return s.length === 8 ? `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}` : '';
}

function money(value) {
  return Number(value).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function csvCell(value) {
  const text = String(value ?? '');
  const s = /^\s*[=+@-]/.test(text) ? "'" + text : text;
  return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export async function collectAuthorizedInvoices(dir, config) {
  const root = path.join(dir, 'invoices');
  let names = [];
  try { names = await fs.readdir(root); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const rows = [];
  for (const name of names) {
    const issuance = await readJson(path.join(root, name, 'issuance.json'));
    const draft = await readJson(path.join(root, name, 'draft.json'));
    if (issuance?.status !== 'authorized' || !draft) continue;
    if (draft.cuit !== String(config.CUIT) || draft.environment !== config.ENVIRONMENT || draft.point !== Number(config.POINT_OF_SALE)) continue;
    rows.push({
      number: Number(issuance.number),
      point: Number(draft.point),
      date: String(draft.date),
      month: String(draft.date).slice(0, 6),
      from: draft.from,
      to: draft.to,
      recipient: draft.recipientName ? `${draft.recipientName} (CUIT ${draft.docNumber})` : 'Consumidor final',
      description: draft.description,
      amount: Number(draft.amount),
      cae: issuance.cae
    });
  }
  return rows.sort((a, b) => a.point - b.point || a.number - b.number);
}

export function summarizeByMonth(rows) {
  const months = new Map();
  for (const row of rows) {
    const entry = months.get(row.month) ?? { month: row.month, count: 0, total: 0 };
    entry.count += 1;
    entry.total += row.amount;
    months.set(row.month, entry);
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export function renderLedgerCsv(rows, months) {
  const lines = ['Mes;Comprobante;Fecha;Desde;Hasta;Receptor;Concepto;Importe ARS;CAE'];
  for (const r of rows) {
    const label = `C ${String(r.point).padStart(5, '0')}-${String(r.number).padStart(8, '0')}`;
    lines.push([`${r.month.slice(0, 4)}-${r.month.slice(4)}`, label, displayDate(r.date), displayDate(r.from), displayDate(r.to), r.recipient, r.description, money(r.amount), r.cae].map(csvCell).join(';'));
  }
  lines.push('', 'Mes;Facturas;Total ARS');
  for (const m of months) lines.push([`${m.month.slice(0, 4)}-${m.month.slice(4)}`, m.count, money(m.total)].map(csvCell).join(';'));
  const total = months.reduce((sum, m) => sum + m.total, 0);
  lines.push(['Total', rows.length, money(total)].map(csvCell).join(';'));
  return BOM + lines.join('\r\n') + '\r\n';
}

export async function exportLedger(dir, { year, config }) {
  if (year != null && !/^\d{4}$/.test(String(year))) throw new Error('year must have four digits');
  const all = await collectAuthorizedInvoices(dir, config);
  const rows = year ? all.filter(r => r.date.startsWith(String(year))) : all;
  const months = summarizeByMonth(rows);
  const total = months.reduce((sum, m) => sum + m.total, 0);
  const outDir = path.join(dir, 'ledger');
  await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
  const fileName = `facturacion-mensual${year ? `-${year}` : ''}.csv`;
  const filePath = path.join(outDir, fileName);
  await fs.writeFile(filePath, renderLedgerCsv(rows, months), { mode: 0o600 });
  const text = ['Monthly billing (authorized invoices only):', ...months.map(m => `${m.month.slice(0, 4)}-${m.month.slice(4)}: ${m.count} invoices, ARS ${money(m.total)}`), `Total: ${rows.length} invoices, ARS ${money(total)}`].join('\n');
  return { text, filePath, fileName, mimeType: 'text/csv; charset=UTF-8', kind: 'document', months, total };
}
