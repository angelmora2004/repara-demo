import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../../build/apps-script/Repara.js', import.meta.url), 'utf8');

function runtime({ access = 'private', actor = 'owner@example.test', failRead = false, locked = false } = {}) {
  const sheets = [];
  const logs = [];
  let released = 0;
  function addSheet(name, rows = []) {
    const sheet = {
      name, rows,
      getName() { return this.name; },
      setName(value) { this.name = value; return this; },
      getLastRow() { return this.rows.length; },
      getLastColumn() { return this.rows[0]?.length ?? 0; },
      getRange() { return { getValues: () => sheet.rows, setValues: rows => { sheet.rows = rows; } }; },
      setFrozenRows() {},
    };
    sheets.push(sheet);
    return sheet;
  }
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => ({ SPREADSHEET_ID: 'test-sheet', IMGBB_API_KEY: 'test-only-marker' })[key] }) },
    DriveApp: { Access: { PRIVATE: 'private' }, getFileById: () => ({ getSharingAccess: () => access, getOwner: () => ({ getEmail: () => 'owner@example.test' }) }) },
    Session: { getActiveUser: () => ({ getEmail: () => actor }) },
    SpreadsheetApp: { openById: () => { if (failRead) throw new Error('sensitive-provider-details'); return { getSheets: () => sheets, insertSheet: name => addSheet(name) }; }, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock: () => { released++; } }) },
    console: { log: value => logs.push(value) },
  });
  vm.runInContext(source, context);
  return { context, sheets, logs, addSheet, released: () => released };
}

test('inicializa ocho hojas, reutiliza hoja1 y permite reintentar sin duplicados', () => {
  const r = runtime();
  r.addSheet('hoja1');
  r.context.initializeRepara();
  r.context.initializeRepara();
  assert.equal(r.sheets.length, 8);
  assert.equal(r.sheets[0].name, 'Usuarios');
  r.context.verifyRepara();
  assert.deepEqual(JSON.parse(r.logs.at(-1)), { schema_ready: true, imgbb_configured: true, authentication_ready: false, api_ready: false });
  assert.equal(r.released(), 2);
  assert.ok(!r.logs.join('').includes('test-only-marker'));
  assert.ok(!r.logs.join('').includes('test-sheet'));
});

for (const access of ['anyone', 'anyone-with-link', 'domain']) {
  test(`deniega acceso general ${access} antes de escribir`, () => {
    const r = runtime({ access });
    assert.throws(() => r.context.initializeRepara(), /RESTRICT_SHEET_ACCESS/);
    assert.equal(r.sheets.length, 0);
    assert.equal(r.released(), 1);
  });
}

for (const actor of ['', 'technician@example.test']) {
  test(`deniega inicialización sin identidad del propietario (${actor || 'vacía'})`, () => {
    const r = runtime({ actor });
    assert.throws(() => r.context.initializeRepara(), /OWNER_REQUIRED/);
    assert.equal(r.sheets.length, 0);
  });
}

test('prevalida esquema completo sin modificar otras hojas ante conflicto', () => {
  const r = runtime();
  const existing = r.addSheet('Clientes', [['unexpected'], ['keep-me']]);
  assert.throws(() => r.context.initializeRepara(), /SCHEMA_MISMATCH/);
  assert.equal(r.sheets.length, 1);
  assert.equal(existing.rows[1][0], 'keep-me');
});

test('no renombra ni elimina una pestaña adicional con datos', () => {
  const r = runtime();
  const existing = r.addSheet('hoja1', [['keep-me']]);
  assert.throws(() => r.context.initializeRepara(), /UNEXPECTED_SHEETS_REVIEW_REQUIRED/);
  assert.equal(existing.name, 'hoja1');
  assert.equal(r.sheets.length, 1);
});

test('conserva registros al reejecutar', () => {
  const r = runtime();
  r.context.initializeRepara();
  const clients = r.sheets.find(sheet => sheet.name === 'Clientes');
  clients.rows.push(['client-test', 'Ficticio']);
  r.context.initializeRepara();
  assert.equal(clients.rows[1][0], 'client-test');
});

test('rechaza lock ocupado y no escribe', () => {
  const r = runtime({ locked: true });
  assert.throws(() => r.context.initializeRepara(), /BUSY_RETRY/);
  assert.equal(r.sheets.length, 0);
  assert.equal(r.released(), 0);
});

test('no revela detalles internos de errores de servicios', () => {
  const r = runtime({ failRead: true });
  assert.throws(() => r.context.initializeRepara(), /^Error: SERVICE_UNAVAILABLE$/);
  assert.deepEqual(r.logs, []);
  assert.equal(r.released(), 1);
});

test('no expone endpoints ni accesos de negocio sin autenticar', () => {
  const r = runtime();
  assert.equal(r.context.doGet, undefined);
  assert.equal(r.context.doPost, undefined);
});
