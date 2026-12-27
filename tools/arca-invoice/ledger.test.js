import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { exportLedger } from './ledger.js';

test('ledger limits monthly billing to matching authorized invoices and protects CSV cells', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { ENVIRONMENT: 'homologation', CUIT: 'example', POINT_OF_SALE: 1 };
  const draft = { environment: 'homologation', cuit: 'example', point: 1, date: '20250102', amount: 12.5, description: '=1+1' };
  for (const [i, changes] of [{}, {}, { point: 2 }, { environment: 'production' }, { date: '20240101' }, { cuit: 'other' }].entries()) {
    const dir = path.join(root, 'invoices', String(i));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'draft.json'), JSON.stringify({ ...draft, ...changes }));
    await writeFile(path.join(dir, 'issuance.json'), JSON.stringify({ number: i + 1, status: i === 1 ? 'rejected' : 'authorized' }));
  }
  await assert.rejects(exportLedger(root, { config, year: '../../invalid' }), /four digits/);
  const result = await exportLedger(root, { config, year: '2025' });
  assert.deepEqual(result.months, [{ month: '202501', count: 1, total: 12.5 }]);
  const csv = await readFile(result.filePath, 'utf8');
  assert.ok(csv.startsWith('\uFEFF') && csv.includes(";'=1+1;"));
});
