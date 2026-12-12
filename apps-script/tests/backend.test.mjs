import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash, randomUUID, pbkdf2Sync } from 'node:crypto';
import ts from '../../node_modules/typescript/lib/typescript.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
const source = readFileSync(new URL('../backend/domain.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { Backend } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = (value, salt) => hash(value + ':' + salt); // Las reglas usan un puerto; el KDF real se prueba aparte.
function fixture(tick = false) {
  const tables = Object.fromEntries(['Usuarios', 'Técnicos', 'Clientes', 'Reparaciones', 'Diagnósticos', 'Actividad', 'Configuración', 'Sessions'].map(name => [name, []]));
  let now = Date.parse('2026-11-11T12:00:00Z');
  let fail = '';
  const store = {
    all: table => structuredClone(tables[table]), now: () => { const value = now; if (tick) now++; return value; }, id: randomUUID, hash, password: secret,
    upload() { return 'https://i.ibb.co/ficticio/image.png'; },
    put(table, row) {
      if (fail === table) throw Error('simulated-write-failure');
      const key = table === 'Configuración' ? 'key' : 'id';
      const index = tables[table].findIndex(item => item[key] === row[key]);
      if (index < 0) tables[table].push(structuredClone(row)); else tables[table][index] = structuredClone(row);
    },
    remove(table, id) { tables[table] = tables[table].filter(row => row.id !== id); },
  };
  const backend = new Backend(store);
  backend.bootstrap('admin@example.test', 'secret-admin');
  const admin = backend.login({ email: 'admin@example.test', password: 'secret-admin' }).token;
  const invoke = (token, action, data = {}, request_id = randomUUID()) => backend.execute({ token, action, data, request_id });
  function technician(email) {
    const user = invoke(admin, 'users.create', { email, password: 'secret-tech', role: 'technician' });
    const tech = invoke(admin, 'technicians.create', { user_id: user.id, display_name: email });
    const token = backend.login({ email, password: 'secret-tech' }).token;
    return { user, tech, token };
  }
  const a = technician('a@example.test'), b = technician('b@example.test');
  const client = invoke(a.token, 'clients.create', { first_name: 'Cliente', last_name: 'Ficticio', phone: '+593000000' });
  const create = (token = a.token, extra = {}) => invoke(token, 'repairs.create', { client_id: client.id, device_type: 'smartphone', device: 'Equipo ficticio', reported_issue: 'No enciende', ...extra });
  return { tables, store, backend, admin, a, b, invoke, client, create, advance: ms => { now += ms; }, fail: table => { fail = table; } };
}
function denies(fn, code) { assert.throws(fn, error => error.code === code); }

test('PBKDF2 real coincide con OpenSSL a 600000 iteraciones y Unicode no se trunca', () => {
  for (const [password, salt] of [['password', 'salt'], ['contraseña 🔧'.repeat(9), 'sal-única']]) {
    const actual = Buffer.from(pbkdf2(sha256, Buffer.from(password), Buffer.from(salt), { c: 600000, dkLen: 32 })).toString('hex');
    assert.equal(actual, pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex'));
  }
});
test('contraseña incorrecta y usuario inexistente responden igual; bootstrap no repetible', () => {
  const f = fixture();
  denies(() => f.backend.login({ email: 'none@example.test', password: 'invalid-secret' }), 'INVALID_CREDENTIALS');
  denies(() => f.backend.login({ email: 'a@example.test', password: 'invalid-secret' }), 'INVALID_CREDENTIALS');
  denies(() => f.backend.bootstrap('new@example.test', 'other-secret'), 'ALREADY_INITIALIZED');
});
test('sesión válida hasta antes de 12h, expira exactamente a 12h sin renovar', () => {
  const f = fixture();
  const before = structuredClone(f.tables.Sessions);
  f.advance(12 * 60 * 60 * 1000 - 1);
  f.invoke(f.a.token, 'auth.me');
  assert.deepEqual(f.tables.Sessions, before);
  f.advance(1); denies(() => f.invoke(f.a.token, 'auth.me'), 'UNAUTHENTICATED');
  assert.ok(!JSON.stringify(f.tables.Sessions).includes(f.a.token));
});
test('logout revoca inmediatamente y no acepta token manipulado', () => {
  const f = fixture();
  f.invoke(f.a.token, 'auth.logout');
  denies(() => f.invoke(f.a.token, 'auth.me'), 'UNAUTHENTICATED');
  denies(() => f.invoke('0'.repeat(64), 'auth.me'), 'UNAUTHENTICATED');
});
test('reloj avanza durante login: creación y vencimiento conservan exactamente 12 horas', () => {
  const f = fixture(true);
  for (const row of f.tables.Sessions) assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 43200000);
  assert.equal(f.invoke(f.a.token, 'auth.me').id, f.a.user.id);
});
test('técnico creador se asigna desde sesión y no puede elegir asignación/costo final', () => {
  const f = fixture(); const repair = f.create();
  assert.equal(repair.technician_id, f.a.tech.id); assert.equal(repair.estimated_cost, '');
  denies(() => f.create(f.a.token, { technician_id: f.b.tech.id }), 'INVALID_INPUT');
  denies(() => f.create(f.a.token, { final_cost: 100 }), 'INVALID_INPUT');
});
test('filtros efectivos por ID, listados, diagnósticos, actividad y métricas', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'diagnoses.create', { repair_id: repair.id, description: 'Diagnóstico ficticio' });
  assert.equal(f.invoke(f.a.token, 'repairs.list').items.length, 1);
  assert.equal(f.invoke(f.b.token, 'repairs.list').items.length, 0);
  assert.equal(f.invoke(f.b.token, 'dashboard.get').total, 0);
  assert.equal(f.invoke(f.b.token, 'activity.list').items.length, 0);
  for (const action of ['repairs.get', 'diagnoses.list']) denies(() => f.invoke(f.b.token, action, { id: repair.id }), 'NOT_FOUND');
  denies(() => f.invoke(f.b.token, 'diagnoses.create', { repair_id: repair.id, description: 'No permitido' }), 'NOT_FOUND');
});
test('reasignar elimina acceso anterior, incluso para reintento con mismo request_id', () => {
  const f = fixture(); const requestId = randomUUID();
  const data = { client_id: f.client.id, device_type: 'tablet', device: 'Tableta', reported_issue: 'Pantalla' };
  const repair = f.invoke(f.a.token, 'repairs.create', data, requestId);
  f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: f.b.tech.id });
  denies(() => f.invoke(f.a.token, 'repairs.get', { id: repair.id }), 'NOT_FOUND');
  denies(() => f.invoke(f.a.token, 'repairs.create', data, requestId), 'NOT_FOUND');
  assert.equal(f.invoke(f.b.token, 'repairs.get', { id: repair.id }).version, 2);
});
test('técnico actualiza estimado; final, borrado y reasignación se deniegan', () => {
  const f = fixture(); const repair = f.create();
  const updated = f.invoke(f.a.token, 'repairs.update', { id: repair.id, version: 1, estimated_cost: 12.34 });
  assert.equal(updated.estimated_cost, 12.34);
  denies(() => f.invoke(f.a.token, 'repairs.update', { id: repair.id, version: 2, final_cost: 1 }), 'INVALID_INPUT');
  for (const action of ['repairs.delete', 'repairs.assign']) denies(() => f.invoke(f.a.token, action, { id: repair.id, version: 2 }), 'FORBIDDEN');
  denies(() => f.invoke(f.a.token, 'repairs.update', { id: repair.id, version: 1, estimated_cost: 1 }), 'CONFLICT');
});
test('repairs.get y repairs.list derivan nombres de técnico y cliente sin columnas nuevas', () => {
  const f = fixture(); const repair = f.create();
  // La escritura también devuelve los nombres, pero la fila persistida no gana campos.
  assert.equal(repair.technician_name, 'a@example.test');
  assert.equal(repair.customer_name, 'Cliente Ficticio');
  assert.ok(!('technician_name' in f.tables.Reparaciones[0]));
  assert.ok(!('customer_name' in f.tables.Reparaciones[0]));
  assert.ok(!JSON.stringify(f.tables.Actividad).includes('technician_name'));
  const detail = f.invoke(f.a.token, 'repairs.get', { id: repair.id });
  assert.equal(detail.technician_name, 'a@example.test');
  assert.equal(detail.customer_name, 'Cliente Ficticio');
  // Contrato aditivo: los campos originales siguen intactos.
  assert.equal(detail.technician_id, f.a.tech.id);
  assert.equal(detail.client_id, f.client.id);
  const admin = f.invoke(f.admin, 'repairs.get', { id: repair.id });
  assert.equal(admin.technician_name, 'a@example.test');
  assert.equal(admin.customer_name, 'Cliente Ficticio');
  const listed = f.invoke(f.a.token, 'repairs.list').items[0];
  assert.equal(listed.technician_name, 'a@example.test');
  assert.equal(listed.customer_name, 'Cliente Ficticio');
});
test('nombres: técnico ajeno no recibe filas; reasignar actualiza el nombre visible', () => {
  const f = fixture(); const repair = f.create();
  assert.deepEqual(f.invoke(f.b.token, 'repairs.list').items, []);
  denies(() => f.invoke(f.b.token, 'repairs.get', { id: repair.id }), 'NOT_FOUND');
  const assigned = f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: f.b.tech.id });
  assert.equal(assigned.technician_name, 'b@example.test');
  assert.equal(f.invoke(f.b.token, 'repairs.get', { id: repair.id }).technician_name, 'b@example.test');
});
test('nombres: sin técnico o con ficha/cliente inexistente devuelve cadenas vacías', () => {
  const f = fixture();
  const unassigned = f.invoke(f.admin, 'repairs.create', { client_id: f.client.id, device_type: 'laptop', device: 'Equipo', reported_issue: 'Falla' });
  assert.equal(unassigned.technician_name, '');
  assert.equal(unassigned.customer_name, 'Cliente Ficticio');
  const repair = f.create();
  f.tables['Técnicos'] = [];
  f.tables.Clientes = [];
  // Cada solicitud real usa un Backend nuevo: evita la caché por solicitud de la instancia compartida.
  const fresh = new Backend(f.store);
  const detail = fresh.execute({ token: f.admin, action: 'repairs.get', data: { id: repair.id }, request_id: randomUUID() });
  assert.equal(detail.technician_name, '');
  assert.equal(detail.customer_name, '');
  assert.equal(detail.technician_id, f.a.tech.id);
  assert.equal(detail.client_id, f.client.id);
});
test('nombres: el reintento idempotente de una escritura también los deriva', () => {
  const f = fixture(), requestId = randomUUID();
  const data = { client_id: f.client.id, device_type: 'tablet', device: 'Tableta', reported_issue: 'Pantalla' };
  const first = f.invoke(f.a.token, 'repairs.create', data, requestId);
  const replay = f.invoke(f.a.token, 'repairs.create', data, requestId);
  assert.deepEqual(replay, first);
  assert.equal(replay.technician_name, 'a@example.test');
  assert.equal(replay.customer_name, 'Cliente Ficticio');
});
test('cliente exige nombres y teléfono, email opcional, búsqueda con proyección mínima', () => {
  const f = fixture();
  for (const key of ['first_name', 'last_name', 'phone']) {
    const data = { first_name: 'Nombre', last_name: 'Apellido', phone: '123' }; delete data[key];
    denies(() => f.invoke(f.a.token, 'clients.create', data), 'INVALID_INPUT');
  }
  const item = f.invoke(f.a.token, 'clients.search', { query: 'Cliente' }).items[0];
  assert.deepEqual(Object.keys(item).sort(), ['first_name', 'id', 'last_name', 'phone']);
  denies(() => f.invoke(f.a.token, 'clients.list'), 'FORBIDDEN');
  denies(() => f.invoke(f.a.token, 'clients.search', { query: '' }), 'INVALID_INPUT');
  denies(() => f.invoke(f.a.token, 'clients.update', { id: f.client.id, version: 1 }), 'FORBIDDEN');
});
test('clientes: duplicados por teléfono normalizado o correo no vacío se rechazan en creación y edición', () => {
  const f = fixture();
  const base = f.invoke(f.a.token, 'clients.create', { first_name: 'Base', last_name: 'Ficticio', phone: '+593 99-000-111', email: 'Base@Example.test' });
  // The rule belongs to the domain: a technician creating clients is subject to it too.
  denies(() => f.invoke(f.a.token, 'clients.create', { first_name: 'Otro', last_name: 'Ficticio', phone: '59399000111', email: '' }), 'ALREADY_EXISTS');
  // Email: spaces and case normalize equally; a different phone does not matter.
  denies(() => f.invoke(f.admin, 'clients.create', { first_name: 'Otro', last_name: 'Ficticio', phone: '222', email: '  base@example.TEST ' }), 'ALREADY_EXISTS');
  // An empty email never blocks.
  const free = f.invoke(f.a.token, 'clients.create', { first_name: 'Sin', last_name: 'Correo', phone: '333' });
  assert.equal(free.email, '');
  // An edit ignores itself even when it repeats phone and email in another format.
  const same = f.invoke(f.admin, 'clients.update', { id: base.id, version: 1, first_name: 'Base', last_name: 'Editado', phone: '593 99 000 111', email: 'base@example.test' });
  assert.equal(same.version, 2);
  // An edit colliding with another client is rejected by phone...
  denies(() => f.invoke(f.admin, 'clients.update', { id: free.id, version: 1, first_name: 'Sin', last_name: 'Correo', phone: '+59399000111', email: '' }), 'ALREADY_EXISTS');
  // ...or by non-empty email.
  const withEmail = f.invoke(f.admin, 'clients.create', { first_name: 'Con', last_name: 'Correo', phone: '444', email: 'otro@example.test' });
  denies(() => f.invoke(f.admin, 'clients.update', { id: withEmail.id, version: 1, first_name: 'Con', last_name: 'Correo', phone: '555', email: 'BASE@example.test' }), 'ALREADY_EXISTS');
  // A non-colliding change is still allowed.
  assert.equal(f.invoke(f.admin, 'clients.update', { id: free.id, version: 1, first_name: 'Sin', last_name: 'Correo', phone: '666', email: 'libre@example.test' }).version, 2);
});
test('clientes: dos filas históricas duplicadas se editan sin introducir un conflicto nuevo', () => {
  const f = fixture();
  // Filas anteriores a la política: comparten teléfono normalizado y correo.
  f.tables.Clientes.push(
    { id: 'legacy-a', first_name: 'Antiguo', last_name: 'A', phone: '+593 11', email: 'Legacy@Example.test', created_at: '2026-01-01T00:00:00.000Z', version: 1 },
    { id: 'legacy-b', first_name: 'Antiguo', last_name: 'B', phone: '59311', email: 'legacy@example.test', created_at: '2026-01-01T00:00:00.000Z', version: 1 },
  );
  // Instancia nueva: la caché por solicitud de f.backend no conoce las filas insertadas.
  const backend = new Backend(f.store);
  const invoke = (token, action, data = {}) => backend.execute({ token, action, data, request_id: randomUUID() });
  // Crear sigue rechazando cualquier duplicado, también contra el histórico.
  denies(() => invoke(f.a.token, 'clients.create', { first_name: 'Otro', last_name: 'Ficticio', phone: '593-11' }), 'ALREADY_EXISTS');
  // Editar cualquiera conservando los campos compartidos no agrega conflicto: se permite.
  assert.equal(invoke(f.admin, 'clients.update', { id: 'legacy-a', version: 1, first_name: 'Antiguo', last_name: 'A2', phone: '59311', email: 'legacy@example.test' }).version, 2);
  assert.equal(invoke(f.admin, 'clients.update', { id: 'legacy-b', version: 1, first_name: 'Antiguo', last_name: 'B2', phone: '+593 11', email: 'LEGACY@example.test' }).version, 2);
  // Un choque con un tercer cliente sí es un conflicto nuevo y se rechaza.
  invoke(f.a.token, 'clients.create', { first_name: 'Tercero', last_name: 'Ficticio', phone: '777' });
  denies(() => invoke(f.admin, 'clients.update', { id: 'legacy-a', version: 2, first_name: 'Antiguo', last_name: 'A2', phone: '777', email: 'legacy@example.test' }), 'ALREADY_EXISTS');
});
test('catálogo de dispositivos y precisión de costos se validan', () => {
  const f = fixture();
  for (const device_type of ['smartphone', 'tablet', 'laptop', 'desktop', 'smartwatch', 'other']) assert.equal(f.create(f.a.token, { device_type }).device_type, device_type);
  denies(() => f.create(f.a.token, { device_type: 'television' }), 'INVALID_INPUT');
  for (const estimated_cost of [-1, 1.234, Infinity, '10']) denies(() => f.create(f.a.token, { estimated_cost }), 'INVALID_INPUT');
});
test('admin puede cambiar costo, estado y borrar; protege relaciones', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.admin, 'repairs.update', { id: repair.id, version: 1, final_cost: 50 });
  f.invoke(f.admin, 'repairs.status', { id: repair.id, version: 2, status: 'delivered' });
  denies(() => f.invoke(f.admin, 'clients.delete', { id: f.client.id, version: 1 }), 'RELATED_RECORDS');
  const requestId = randomUUID();
  assert.deepEqual(f.invoke(f.admin, 'repairs.delete', { id: repair.id, version: 3 }, requestId), { deleted: true });
  assert.deepEqual(f.invoke(f.admin, 'repairs.delete', { id: repair.id, version: 3 }, requestId), { deleted: true });
});
test('idempotencia evita creación duplicada; payload distinto da conflicto', () => {
  const f = fixture(), requestId = randomUUID();
  const data = { first_name: 'Idem', last_name: 'Ficticio', phone: '000' };
  assert.deepEqual(f.invoke(f.a.token, 'clients.create', data, requestId), f.invoke(f.a.token, 'clients.create', data, requestId));
  assert.equal(f.tables.Clientes.length, 2);
  denies(() => f.invoke(f.a.token, 'clients.create', { ...data, phone: '999' }, requestId), 'CONFLICT');
});
test('fallo parcial queda preparado y bloquea escrituras posteriores para recuperación', () => {
  const f = fixture(); f.fail('Reparaciones');
  assert.throws(() => f.create(), /simulated-write-failure/);
  f.fail(''); denies(() => f.create(), 'RECOVERY_REQUIRED');
  assert.ok(f.tables.Actividad.some(row => JSON.parse(row.changes).phase === 'prepared'));
});
test('desactivar o cambiar contraseña revoca sesiones y nunca devuelve hashes/sales', () => {
  const f = fixture();
  f.invoke(f.admin, 'users.password', { id: f.a.user.id, version: 1, password: 'new-secret-a' });
  denies(() => f.invoke(f.a.token, 'auth.me'), 'UNAUTHENTICATED');
  f.invoke(f.admin, 'users.update', { id: f.b.user.id, version: 1, active: false });
  denies(() => f.invoke(f.b.token, 'auth.me'), 'UNAUTHENTICATED');
  const users = f.invoke(f.admin, 'users.list');
  assert.ok(!JSON.stringify(users).includes('password_'));
  const audit = JSON.stringify(f.invoke(f.admin, 'activity.list'));
  assert.ok(!audit.includes('password_hash')); assert.ok(!audit.includes('password_salt'));
  assert.ok(!audit.includes('new-secret-a'));
});
test('limitación de intentos persiste en Configuración y no acepta rol falsificado', () => {
  const f = fixture();
  let limited = false;
  for (let i = 0; i < 45; i++) { try { f.backend.login({ email: 'random@example.test', password: 'wrong-secret' }); } catch (error) { if (error.code === 'RATE_LIMITED') limited = true; } }
  assert.ok(limited); assert.ok(f.tables.Configuración.some(row => row.key.startsWith('security:')));
  denies(() => f.backend.execute({ token: f.a.token, action: 'users.list', role: 'admin', data: {} }), 'INVALID_INPUT');
  denies(() => f.invoke(f.a.token, 'users.list'), 'FORBIDDEN');
});
test('operaciones desconocidas deniegan por defecto', () => {
  const f = fixture();
  denies(() => f.invoke(f.admin, 'arbitrary.operation'), 'FORBIDDEN');
  denies(() => f.invoke(f.admin, 'settings.set', { key: 'security:secret', value: 'x', version: 0 }), 'FORBIDDEN');
});
test('técnico avanza secuencialmente hasta listo; entrega, cancelación y retrocesos son administrativos', () => {
  const f = fixture(); const repair = f.create(); let version = 1;
  denies(() => f.invoke(f.a.token, 'repairs.status', { id: repair.id, version, status: 'repairing' }), 'FORBIDDEN');
  for (const status of ['diagnosing', 'awaiting_approval', 'repairing', 'ready']) {
    f.invoke(f.a.token, 'repairs.status', { id: repair.id, version, status }); version++;
  }
  for (const status of ['delivered', 'cancelled', 'diagnosing']) denies(() => f.invoke(f.a.token, 'repairs.status', { id: repair.id, version, status }), 'FORBIDDEN');
  assert.equal(f.invoke(f.admin, 'repairs.status', { id: repair.id, version, status: 'delivered' }).status, 'delivered');
});
test('solicitud de cancelación: técnico asignado solicita; admin aprueba y cancela', () => {
  const f = fixture(); const repair = f.create();
  // Un técnico no asignado ni siquiera puede ver la reparación.
  denies(() => f.invoke(f.b.token, 'repairs.cancel_request', { id: repair.id, version: 1 }), 'NOT_FOUND');
  denies(() => f.invoke(f.b.token, 'repairs.cancellation', { id: repair.id }), 'NOT_FOUND');
  // El administrador no solicita: cancela directamente.
  denies(() => f.invoke(f.admin, 'repairs.cancel_request', { id: repair.id, version: 1 }), 'FORBIDDEN');
  // Solicitar no modifica la reparación.
  const requested = f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 });
  assert.equal(requested.status, 'received'); assert.equal(requested.version, 1);
  const pending = f.invoke(f.a.token, 'repairs.cancellation', { id: repair.id }).pending;
  assert.equal(pending.requested_by, f.a.user.id);
  // Doble solicitud rechazada.
  denies(() => f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 }), 'ALREADY_REQUESTED');
  // Aprobar es exclusivo del administrador y exige la versión vigente.
  denies(() => f.invoke(f.a.token, 'repairs.cancel_approve', { id: repair.id, version: 1 }), 'FORBIDDEN');
  denies(() => f.invoke(f.admin, 'repairs.cancel_approve', { id: repair.id, version: 2 }), 'CONFLICT');
  const approved = f.invoke(f.admin, 'repairs.cancel_approve', { id: repair.id, version: 1 });
  assert.equal(approved.status, 'cancelled'); assert.equal(approved.version, 2);
  assert.equal(f.invoke(f.admin, 'repairs.cancellation', { id: repair.id }).pending, null);
  // Ya cancelada: no hay nada que solicitar ni aprobar.
  denies(() => f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 2 }), 'INVALID_STATUS');
  denies(() => f.invoke(f.admin, 'repairs.cancel_approve', { id: repair.id, version: 2 }), 'INVALID_STATUS');
});
test('solicitud de cancelación: el admin rechaza y la reparación sigue operativa', () => {
  const f = fixture(); const repair = f.create();
  denies(() => f.invoke(f.admin, 'repairs.cancel_reject', { id: repair.id, version: 1 }), 'NO_PENDING_REQUEST');
  f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 });
  denies(() => f.invoke(f.a.token, 'repairs.cancel_reject', { id: repair.id, version: 1 }), 'FORBIDDEN');
  const rejected = f.invoke(f.admin, 'repairs.cancel_reject', { id: repair.id, version: 1 });
  assert.equal(rejected.status, 'received'); assert.equal(rejected.version, 1);
  assert.equal(f.invoke(f.admin, 'repairs.cancellation', { id: repair.id }).pending, null);
  // Tras el rechazo puede solicitarse de nuevo.
  f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 });
  assert.ok(f.invoke(f.a.token, 'repairs.cancellation', { id: repair.id }).pending);
});
test('cancelación directa del técnico sigue denegada; la del admin resuelve la solicitud', () => {
  const f = fixture(); const repair = f.create();
  const requestId = randomUUID();
  f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 }, requestId);
  // Reintento idempotente: no duplica la solicitud.
  f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: 1 }, requestId);
  assert.equal(f.tables.Actividad.filter(row => row.action === 'repairs.cancel_request').length, 1);
  denies(() => f.invoke(f.a.token, 'repairs.status', { id: repair.id, version: 1, status: 'cancelled' }), 'FORBIDDEN');
  // El admin cancela directamente: la solicitud queda resuelta.
  f.invoke(f.admin, 'repairs.status', { id: repair.id, version: 1, status: 'cancelled' });
  // Reabrir la reparación no resucita la solicitud anterior.
  f.invoke(f.admin, 'repairs.status', { id: repair.id, version: 2, status: 'repairing' });
  assert.equal(f.invoke(f.admin, 'repairs.cancellation', { id: repair.id }).pending, null);
});
test('cancelación: una reparación entregada no admite solicitud', () => {
  const f = fixture(); const repair = f.create(); let version = 1;
  for (const status of ['diagnosing', 'awaiting_approval', 'repairing', 'ready']) { f.invoke(f.a.token, 'repairs.status', { id: repair.id, version, status }); version++; }
  const delivered = f.invoke(f.admin, 'repairs.status', { id: repair.id, version, status: 'delivered' });
  denies(() => f.invoke(f.a.token, 'repairs.cancel_request', { id: repair.id, version: delivered.version }), 'INVALID_STATUS');
});
test('fotos: solo admin o técnico asignado puede subir/consultar; reasignación retira acceso', () => {
  const f = fixture(); const repair = f.create();
  denies(() => f.invoke(f.b.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' }), 'NOT_FOUND');
  const image = f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  assert.equal(image.url, 'https://i.ibb.co/ficticio/image.png');
  assert.equal(f.invoke(f.admin, 'images.list', { id: repair.id }).items.length, 1);
  denies(() => f.invoke(f.b.token, 'images.list', { id: repair.id }), 'NOT_FOUND');
  f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 2, technician_id: f.b.tech.id });
  denies(() => f.invoke(f.a.token, 'images.list', { id: repair.id }), 'NOT_FOUND');
  assert.equal(f.invoke(f.b.token, 'images.list', { id: repair.id }).items.length, 1);
});
test('técnico no opera reparaciones ajenas ni campos no permitidos en las propias', () => {
  const f = fixture(); const repair = f.create();
  for (const [action, data] of [
    ['repairs.get', { id: repair.id }],
    ['repairs.update', { id: repair.id, version: 1, estimated_cost: 5 }],
    ['repairs.status', { id: repair.id, version: 1, status: 'diagnosing' }],
    ['repairs.delete', { id: repair.id, version: 1 }],
  ]) denies(() => f.invoke(f.b.token, action, data), 'NOT_FOUND');
  for (const extra of [{ final_cost: 1 }, { device: 'Otro' }, { reported_issue: 'Otra' }, { technician_id: f.b.tech.id }, { status: 'repairing' }, { client_id: f.client.id }]) {
    denies(() => f.invoke(f.a.token, 'repairs.update', { id: repair.id, version: 1, ...extra }), 'INVALID_INPUT');
  }
  denies(() => f.invoke(f.a.token, 'repairs.status', { id: repair.id, version: 1, status: 'inventado' }), 'INVALID_INPUT');
  assert.equal(f.invoke(f.a.token, 'repairs.get', { id: repair.id }).version, 1);
});
test('admin gestiona clientes, técnicos y configuración; borrado protege relaciones', () => {
  const f = fixture(); f.create();
  const standalone = f.invoke(f.admin, 'clients.create', { first_name: 'Sin', last_name: 'Reparación', phone: '1' });
  const updated = f.invoke(f.admin, 'clients.update', { id: standalone.id, version: 1, first_name: 'Con', last_name: 'Nombre', phone: '2', email: '' });
  assert.equal(updated.version, 2); assert.equal(updated.first_name, 'Con'); assert.equal(updated.email, '');
  assert.deepEqual(f.invoke(f.admin, 'clients.delete', { id: standalone.id, version: 2 }), { deleted: true });
  denies(() => f.invoke(f.admin, 'clients.delete', { id: f.client.id, version: 1 }), 'RELATED_RECORDS');
  const technician = f.invoke(f.admin, 'technicians.update', { id: f.a.tech.id, version: 1, display_name: 'Técnico A', available: false });
  assert.equal(technician.available, false); assert.equal(technician.version, 2);
  assert.equal(f.invoke(f.admin, 'technicians.list').items.length, 2);
  assert.deepEqual(f.invoke(f.admin, 'settings.set', { key: 'business_name', value: 'REPARA', version: 0 }), { key: 'business_name', value: 'REPARA', version: 1 });
  assert.deepEqual(f.invoke(f.admin, 'settings.list').items, [{ key: 'business_name', value: 'REPARA', version: 1 }]);
  denies(() => f.invoke(f.admin, 'settings.set', { key: 'business_name', value: 'X', version: 0 }), 'CONFLICT');
  denies(() => f.invoke(f.admin, 'settings.set', { key: 'security:login:global', value: '1', version: 0 }), 'FORBIDDEN');
  denies(() => f.invoke(f.admin, 'settings.set', { key: 'desconocida', value: '1', version: 0 }), 'FORBIDDEN');
});
test('usuarios: duplicado sin distinguir mayúsculas, rol inválido, contraseña corta y último admin', () => {
  const f = fixture();
  denies(() => f.invoke(f.admin, 'users.create', { email: 'A@Example.test', password: 'secret-tech', role: 'technician' }), 'ALREADY_EXISTS');
  denies(() => f.invoke(f.admin, 'users.create', { email: 'new@example.test', password: 'secret-new', role: 'manager' }), 'INVALID_INPUT');
  denies(() => f.invoke(f.admin, 'users.create', { email: 'new@example.test', password: 'corta', role: 'technician' }), 'INVALID_INPUT');
  const admin = f.invoke(f.admin, 'users.list').items.find(user => user.role === 'admin');
  denies(() => f.invoke(f.admin, 'users.update', { id: admin.id, version: admin.version, active: false }), 'LAST_ADMIN');
  denies(() => f.invoke(f.admin, 'users.update', { id: f.a.user.id, version: 1, active: 'false' }), 'INVALID_INPUT');
});
test('asignación rechaza técnico inexistente o no disponible', () => {
  const f = fixture(); const repair = f.create();
  denies(() => f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: 'no-existe' }), 'NOT_FOUND');
  denies(() => f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: f.client.id }), 'NOT_FOUND');
  f.invoke(f.admin, 'technicians.update', { id: f.b.tech.id, version: 1, display_name: 'B', available: false });
  denies(() => f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: f.b.tech.id }), 'INVALID_ASSIGNMENT');
  denies(() => f.invoke(f.admin, 'repairs.create', { client_id: f.client.id, device_type: 'laptop', device: 'Equipo', reported_issue: 'Falla', technician_id: f.b.tech.id }), 'INVALID_ASSIGNMENT');
  assert.equal(f.invoke(f.admin, 'repairs.assign', { id: repair.id, version: 1, technician_id: f.a.tech.id }).technician_id, f.a.tech.id);
});
test('paginación acepta solo límites 1–100 y calcula next_offset', () => {
  const f = fixture();
  for (let i = 0; i < 3; i++) f.invoke(f.admin, 'clients.create', { first_name: 'Pagina' + i, last_name: 'X', phone: String(i) });
  const first = f.invoke(f.admin, 'clients.list', { limit: 2 });
  assert.equal(first.items.length, 2); assert.equal(first.next_offset, 2);
  const second = f.invoke(f.admin, 'clients.list', { offset: 2, limit: 2 });
  assert.equal(second.items.length, 2); assert.equal(second.next_offset, null);
  assert.equal(f.invoke(f.admin, 'clients.list', { limit: 100 }).items.length, 4);
  assert.equal(f.invoke(f.admin, 'clients.list', {}).items.length, 4);
  for (const limit of [0, 101, 1.5, '2']) denies(() => f.invoke(f.admin, 'clients.list', { limit }), 'INVALID_INPUT');
  for (const offset of [-1, 0.5, '0']) denies(() => f.invoke(f.admin, 'clients.list', { offset }), 'INVALID_INPUT');
});
test('múltiples sesiones coexisten y cerrar una no revoca las demás', () => {
  const f = fixture();
  const second = f.backend.login({ email: 'a@example.test', password: 'secret-tech' }).token;
  assert.notEqual(second, f.a.token);
  f.invoke(f.a.token, 'auth.logout');
  denies(() => f.invoke(f.a.token, 'auth.me'), 'UNAUTHENTICATED');
  assert.equal(f.invoke(second, 'auth.me').email, 'a@example.test');
  assert.equal(f.tables.Sessions.filter(row => !row.revoked_at).length, 3);
});
test('el bucket de 5 intentos por correo no bloquea a otro bucket', () => {
  const f = fixture();
  const bucket = address => parseInt(hash(address).slice(0, 2), 16) % 64;
  const blocked = 'blocked@example.test';
  let isolated = 'isolated@example.test';
  for (let i = 0; bucket(isolated) === bucket(blocked) || bucket(isolated) === bucket('a@example.test'); i++) isolated = `isolated${i}@example.test`;
  for (let i = 0; i < 5; i++) denies(() => f.backend.login({ email: blocked, password: 'wrong-secret' }), 'INVALID_CREDENTIALS');
  denies(() => f.backend.login({ email: blocked, password: 'wrong-secret' }), 'RATE_LIMITED');
  denies(() => f.backend.login({ email: isolated, password: 'wrong-secret' }), 'INVALID_CREDENTIALS');
  assert.equal(f.backend.login({ email: 'a@example.test', password: 'secret-tech' }).user.role, 'technician');
});
test('no se borra una reparación con diagnósticos', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'diagnoses.create', { repair_id: repair.id, description: 'Diagnóstico ficticio' });
  denies(() => f.invoke(f.admin, 'repairs.delete', { id: repair.id, version: 1 }), 'RELATED_RECORDS');
  assert.equal(f.invoke(f.admin, 'repairs.get', { id: repair.id }).version, 1);
});
test('images.upload valida entrada, versión y acceso antes de subir', () => {
  const f = fixture(); const repair = f.create();
  denies(() => f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1 }), 'INVALID_IMAGE');
  for (const image of ['', 42, 'x'.repeat(2800001)]) denies(() => f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image }), 'INVALID_IMAGE');
  denies(() => f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 2, image: 'ficticio' }), 'CONFLICT');
  denies(() => f.invoke(f.b.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' }), 'NOT_FOUND');
  const uploaded = f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  assert.deepEqual(uploaded, { url: 'https://i.ibb.co/ficticio/image.png', repair_id: repair.id, version: 2 });
  const photo = f.tables.Actividad.find(row => row.action === 'images.upload');
  assert.deepEqual(f.invoke(f.a.token, 'images.list', { id: repair.id }), { items: [{ id: photo.id, ...uploaded }] });
  assert.equal(f.invoke(f.a.token, 'repairs.get', { id: repair.id }).version, 2);
});
test('images.list omite filas committed sin resultado legible', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  f.tables.Actividad.find(row => row.action === 'images.upload').changes = JSON.stringify({ phase: 'committed' });
  assert.deepEqual(f.invoke(f.a.token, 'images.list', { id: repair.id }), { items: [] });
});
test('images.delete: técnico asignado y admin borran; ajeno, otra reparación, versión y doble borrado se rechazan', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  const first = f.invoke(f.a.token, 'images.list', { id: repair.id }).items[0];
  const other = f.create();
  f.invoke(f.a.token, 'images.upload', { repair_id: other.id, version: 1, image: 'ficticio' });
  const otherPhoto = f.invoke(f.a.token, 'images.list', { id: other.id }).items[0];
  // Entrada inválida: claves ajenas, tipos y versión ausente (misma semántica que el resto de mutaciones).
  for (const [data, code] of [
    [{}, 'INVALID_INPUT'],
    [{ repair_id: repair.id, image_id: 42, version: 2 }, 'INVALID_INPUT'],
    [{ repair_id: repair.id, image_id: first.id, version: 2, extra: true }, 'INVALID_INPUT'],
    [{ repair_id: repair.id, image_id: first.id }, 'CONFLICT'],
  ]) denies(() => f.invoke(f.a.token, 'images.delete', data), code);
  // Técnico ajeno: la reparación no existe para él, sin distinguir la foto.
  denies(() => f.invoke(f.b.token, 'images.delete', { repair_id: repair.id, image_id: first.id, version: 2 }), 'NOT_FOUND');
  // La foto de otra reparación no corresponde a esta.
  denies(() => f.invoke(f.a.token, 'images.delete', { repair_id: repair.id, image_id: otherPhoto.id, version: 2 }), 'NOT_FOUND');
  // Versión obsoleta.
  denies(() => f.invoke(f.a.token, 'images.delete', { repair_id: repair.id, image_id: first.id, version: 1 }), 'CONFLICT');
  // El técnico asignado borra: la reparación sube de versión y la foto desaparece del listado.
  assert.equal(f.invoke(f.a.token, 'images.delete', { repair_id: repair.id, image_id: first.id, version: 2 }).version, 3);
  assert.deepEqual(f.invoke(f.a.token, 'images.list', { id: repair.id }), { items: [] });
  // El admin borra la siguiente foto.
  f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 3, image: 'ficticio' });
  const second = f.invoke(f.a.token, 'images.list', { id: repair.id }).items[0];
  assert.equal(f.invoke(f.admin, 'images.delete', { repair_id: repair.id, image_id: second.id, version: 4 }).version, 5);
  // Doble borrado: con la versión vieja es CONFLICT; con la vigente, la foto ya no existe.
  denies(() => f.invoke(f.admin, 'images.delete', { repair_id: repair.id, image_id: second.id, version: 4 }), 'CONFLICT');
  denies(() => f.invoke(f.admin, 'images.delete', { repair_id: repair.id, image_id: second.id, version: 5 }), 'NOT_FOUND');
  // La otra reparación conserva su foto.
  assert.equal(f.invoke(f.a.token, 'images.list', { id: other.id }).items.length, 1);
});
test('images.delete conserva la subida en Actividad, registra la url y es idempotente', () => {
  const f = fixture(); const repair = f.create();
  const uploaded = f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  const photo = f.invoke(f.a.token, 'images.list', { id: repair.id }).items[0];
  const requestId = randomUUID();
  const first = f.invoke(f.a.token, 'images.delete', { repair_id: repair.id, image_id: photo.id, version: 2 }, requestId);
  // El reintento devuelve el resultado registrado y no vuelve a incrementar la versión.
  assert.deepEqual(f.invoke(f.a.token, 'images.delete', { repair_id: repair.id, image_id: photo.id, version: 2 }, requestId), first);
  assert.equal(f.tables.Reparaciones[0].version, 3);
  const upload = f.tables.Actividad.find(row => row.action === 'images.upload');
  const deletion = f.tables.Actividad.find(row => row.action === 'images.delete');
  const audit = JSON.parse(deletion.changes).audit;
  assert.equal(audit.image_id, upload.id);
  assert.equal(audit.image_url, uploaded.url);
  // No se borran filas de Actividad: la subida sigue siendo la referencia estable.
  assert.equal(f.tables.Actividad.filter(row => row.action === 'images.upload').length, 1);
});
test('images.list proyecta solo los campos del contrato aunque el ledger tenga extras', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  const row = f.tables.Actividad.find(item => item.action === 'images.upload');
  const state = JSON.parse(row.changes);
  state.result = { ...state.result, secret: 'no-debe-salir' };
  row.changes = JSON.stringify(state);
  const items = new Backend(f.store).execute({ token: f.a.token, action: 'images.list', data: { id: repair.id }, request_id: randomUUID() }).items;
  assert.deepEqual(items, [{ id: row.id, url: 'https://i.ibb.co/ficticio/image.png', repair_id: repair.id, version: 2 }]);
  assert.ok(!JSON.stringify(items).includes('no-debe-salir'));
});
test('las acciones de lectura no mutan el almacén', () => {
  const f = fixture(); const repair = f.create();
  f.invoke(f.a.token, 'diagnoses.create', { repair_id: repair.id, description: 'Diagnóstico ficticio' });
  f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  let mutations = 0;
  // Envuelve el mismo almacén para contar cualquier put/remove durante lecturas.
  const backend = new Backend({ ...f.store,
    put: (...args) => { mutations++; return f.store.put(...args); },
    remove: (...args) => { mutations++; return f.store.remove(...args); },
  });
  const read = (token, action, data = {}) => backend.execute({ token, action, data, request_id: randomUUID() });
  for (const [token, action, data] of [
    [f.a.token, 'auth.me'], [f.a.token, 'clients.search', { query: 'Cliente' }], [f.a.token, 'repairs.list'],
    [f.a.token, 'repairs.get', { id: repair.id }], [f.a.token, 'repairs.cancellation', { id: repair.id }], [f.a.token, 'diagnoses.list', { id: repair.id }],
    [f.a.token, 'images.list', { id: repair.id }], [f.a.token, 'dashboard.get'], [f.a.token, 'activity.list'],
    [f.admin, 'clients.list'], [f.admin, 'users.list'], [f.admin, 'technicians.list'], [f.admin, 'settings.list'],
  ]) read(token, action, data);
  assert.equal(mutations, 0);
});
test('una lectura no repara ni abandona el ledger prepared', () => {
  const f = fixture(); f.fail('Reparaciones');
  assert.throws(() => f.create(), /simulated-write-failure/);
  f.fail('');
  const ledger = structuredClone(f.tables.Actividad);
  f.invoke(f.a.token, 'activity.list');
  f.invoke(f.a.token, 'repairs.list');
  assert.deepEqual(f.tables.Actividad, ledger);
  // La recuperación sigue siendo exclusiva de las escrituras.
  denies(() => f.create(), 'RECOVERY_REQUIRED');
});

test('caché de sesión del dominio: evita releer Sessions y se invalida en logout y cambio de contraseña', () => {
  const f = fixture();
  let now = 0;
  const entries = new Map();
  const cache = {
    get: key => { const item = entries.get(key); if (!item) return null; if (item.expiresAt <= now) { entries.delete(key); return null; } return item.value; },
    put: (key, value, seconds) => entries.set(key, { value, expiresAt: now + seconds * 1000 }),
    remove: key => entries.delete(key),
  };
  let sessionsReads = 0;
  const store = { ...f.store, all: table => { if (table === 'Sessions') sessionsReads++; return f.store.all(table); } };
  // Cada llamada simula una ejecución distinta: nuevo Backend y la misma caché compartida.
  const request = (token, action, data = {}) => new Backend(store, cache).execute({ token, action, data, request_id: randomUUID() });
  assert.equal(request(f.a.token, 'auth.me').email, 'a@example.test');
  sessionsReads = 0;
  assert.equal(request(f.a.token, 'auth.me').email, 'a@example.test');
  assert.equal(sessionsReads, 0);
  // Logout elimina la entrada de ese token.
  request(f.a.token, 'auth.logout');
  denies(() => request(f.a.token, 'auth.me'), 'UNAUTHENTICATED');
  // Cambio de contraseña: la entrada sigue en caché, pero la versión del usuario la invalida.
  assert.equal(request(f.b.token, 'auth.me').email, 'b@example.test');
  request(f.admin, 'users.password', { id: f.b.user.id, version: 1, password: 'nueva-segura' });
  const cachedForB = [...entries.values()].map(item => JSON.parse(item.value)).find(value => value.user_id === f.b.user.id);
  assert.equal(cachedForB.user_version, 1);
  denies(() => request(f.b.token, 'auth.me'), 'UNAUTHENTICATED');
});

// --- Punto de entrada index.ts con servicios de Apps Script simulados ---
const indexSource = readFileSync(new URL('../backend/index.ts', import.meta.url), 'utf8');
const transpile = (text, module) => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module } }).outputText;
const domainCjs = transpile(source, ts.ModuleKind.CommonJS);
const indexCjs = transpile(indexSource, ts.ModuleKind.CommonJS);
const SCHEMA = {
  Usuarios: ['id', 'email', 'role', 'active', 'password_hash', 'password_salt', 'password_algorithm', 'password_parameters', 'created_at', 'version'],
  'Técnicos': ['id', 'user_id', 'display_name', 'available', 'created_at', 'version'],
  Clientes: ['id', 'first_name', 'last_name', 'phone', 'email', 'created_at', 'version'],
  Reparaciones: ['id', 'client_id', 'device_type', 'device', 'reported_issue', 'status', 'technician_id', 'estimated_cost', 'final_cost', 'created_at', 'updated_at', 'version'],
  'Diagnósticos': ['id', 'repair_id', 'author_id', 'description', 'created_at'],
  Actividad: ['id', 'actor_id', 'action', 'entity', 'entity_id', 'repair_id', 'created_at', 'changes'],
  'Configuración': ['key', 'value', 'version'],
  Sessions: ['id', 'user_id', 'token_hash', 'created_at', 'expires_at', 'revoked_at'],
};
const ENABLED = { AUTH_BENCHMARK: 'pbkdf2-sha256-v1:600000:32', TRANSPORT_VALIDATED: 'true', API_ENABLED: 'true' };
function runModule(code, context, require) {
  const commonjs = { exports: {} };
  vm.runInContext('(function (exports, require, module) {\n' + code + '\n})', context)(commonjs.exports, require, commonjs);
  return commonjs.exports;
}
function entryRuntime({ properties: initial = {}, locked = false } = {}) {
  const values = new Map(Object.entries(initial));
  const lockState = { attempts: 0, acquisitions: 0 };
  // Contadores de llamadas remotas simuladas para perfilar el camino de una solicitud.
  const counts = { opens: 0, writes: 0, reads: {} };
  const cacheState = { now: 0, entries: new Map() };
  const scriptCache = {
    get: key => {
      const item = cacheState.entries.get(key);
      if (!item) return null;
      if (item.expiresAt <= cacheState.now) { cacheState.entries.delete(key); return null; }
      return item.value;
    },
    put: (key, value, seconds = 600) => { cacheState.entries.set(key, { value: String(value), expiresAt: cacheState.now + seconds * 1000 }); },
    remove: key => { cacheState.entries.delete(key); },
  };
  const tables = new Map(Object.keys(SCHEMA).map(name => [name, [SCHEMA[name].slice()]]));
  const sheets = [...tables.entries()].map(([name, data]) => ({
    getName: () => name,
    getLastRow: () => data.length,
    getLastColumn: () => data[0]?.length ?? 0,
    getRange(row, column, rows = 1, columns = 1) {
      return {
        getValues: () => {
          counts.reads[name] = (counts.reads[name] || 0) + 1;
          return Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => data[row - 1 + r]?.[column - 1 + c] ?? ''));
        },
        setValues: next => {
          counts.writes++;
          next.forEach((line, r) => {
            const target = row - 1 + r;
            while (data.length <= target) data.push([]);
            line.forEach((cell, c) => { data[target][column - 1 + c] = cell; });
          });
        },
      };
    },
    deleteRow: position => { counts.writes++; data.splice(position - 1, 1); },
  }));
  const database = { getSheets: () => sheets, getSheetByName: name => sheets.find(sheet => sheet.getName() === name) ?? null };
  const properties = {
    getProperty: key => values.has(key) ? values.get(key) : null,
    getProperties: () => Object.fromEntries(values),
    setProperty: (key, value) => { values.set(key, String(value)); },
    deleteProperty: key => { values.delete(key); },
  };
  let upload = () => { throw new Error('fetch inesperado'); };
  const fetches = [];
  const context = vm.createContext({
    REPARA_SCHEMA_: SCHEMA,
    console: { log() {} },
    Utilities: {
      getUuid: randomUUID,
      newBlob: value => ({ getBytes: () => Array.from(Buffer.from(String(value), 'utf8')) }),
      base64Decode: value => Array.from(Buffer.from(value, 'base64')),
    },
    PropertiesService: { getScriptProperties: () => properties },
    CacheService: { getScriptCache: () => scriptCache },
    DriveApp: { Access: { PRIVATE: 'private' }, getFileById: () => ({ getSharingAccess: () => 'private', getOwner: () => ({ getEmail: () => 'owner@example.test' }) }) },
    Session: { getActiveUser: () => ({ getEmail: () => 'owner@example.test' }) },
    SpreadsheetApp: { openById: () => { counts.opens++; return database; }, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => { lockState.attempts++; if (locked) return false; lockState.acquisitions++; return true; }, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    UrlFetchApp: { fetch: (...args) => { fetches.push(args); return upload(...args); } },
  });
  const domain = runModule(domainCjs, context, () => { throw new Error('domain no requiere módulos'); });
  const entry = runModule(indexCjs, context, specifier => ({
    './domain': domain,
    '@noble/hashes/pbkdf2.js': { pbkdf2 },
    '@noble/hashes/sha2.js': { sha256 },
  })[specifier] ?? (() => { throw new Error('módulo no simulado: ' + specifier); })());
  const call = event => JSON.parse(entry.post(event).text);
  const request = (token, action, data = {}, request_id = randomUUID()) => call({ postData: { type: 'text/plain', contents: JSON.stringify({ action, token, data, request_id }) } });
  return {
    entry, call, request, tables, fetches, lockState, properties: values, counts, cache: cacheState,
    resetCounts() { counts.opens = 0; counts.writes = 0; counts.reads = {}; },
    advanceCache(ms) { cacheState.now += ms; },
    setUpload: implementation => { upload = implementation; },
    seed(table, row) { tables.get(table).push(SCHEMA[table].map(column => row[column] ?? '')); },
  };
}
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
function imagesRuntime(properties = {}, runtime = {}) {
  const r = entryRuntime({ properties: { ...ENABLED, SPREADSHEET_ID: 'test-sheet', ...properties }, ...runtime });
  const now = Date.now(), token = 'a'.repeat(64), stamp = new Date(now).toISOString();
  r.seed('Usuarios', { id: 'user-admin', email: 'admin@example.test', role: 'admin', active: true, password_hash: '', password_salt: '', password_algorithm: 'pbkdf2-sha256-v1', password_parameters: '{}', created_at: stamp, version: 1 });
  r.seed('Sessions', { id: 'session-1', user_id: 'user-admin', token_hash: hash(token), created_at: stamp, expires_at: new Date(now + 43200000).toISOString(), revoked_at: '' });
  r.seed('Clientes', { id: 'client-1', first_name: 'Cliente', last_name: 'Ficticio', phone: '1', email: '', created_at: stamp, version: 1 });
  r.seed('Reparaciones', { id: 'repair-1', client_id: 'client-1', device_type: 'smartphone', device: 'Equipo', reported_issue: 'Falla', status: 'received', technician_id: '', estimated_cost: '', final_cost: '', created_at: stamp, updated_at: stamp, version: 1 });
  return { ...r, token };
}
test('post: prueba de transporte responde el nonce sin exigir habilitación', () => {
  const r = entryRuntime();
  const nonce = randomUUID();
  const probe = event => r.call({ postData: { type: 'text/plain;charset=utf-8', contents: JSON.stringify(event) } });
  assert.deepEqual(probe({ action: 'transport.probe', nonce }), { ok: true, data: { nonce } });
  assert.equal(probe({ action: 'transport.probe', nonce: 'invalido' }).error.code, 'INVALID_REQUEST');
  assert.equal(probe({ action: 'transport.probe', nonce, relleno: 'x'.repeat(1100) }).error.code, 'AUTH_VALIDATION_REQUIRED');
});
test('post: gating exige benchmark, transporte validado y API habilitada en orden', () => {
  const r = entryRuntime();
  const request = { action: 'auth.me', token: 'a'.repeat(64), data: {}, request_id: randomUUID() };
  const call = () => r.call({ postData: { type: 'text/plain', contents: JSON.stringify(request) } });
  assert.equal(call().error.code, 'AUTH_VALIDATION_REQUIRED');
  r.properties.set('AUTH_BENCHMARK', ENABLED.AUTH_BENCHMARK);
  assert.equal(call().error.code, 'API_NOT_ENABLED');
  r.properties.set('TRANSPORT_VALIDATED', 'true');
  assert.equal(call().error.code, 'API_NOT_ENABLED');
  r.properties.set('API_ENABLED', 'true');
  assert.equal(call().error.code, 'CONFIGURATION_REQUIRED');
});
test('post: tipo de contenido, tamaño y JSON inválido fallan sin filtrar detalles', () => {
  const r = entryRuntime({ properties: { ...ENABLED, SPREADSHEET_ID: 'test-sheet' } });
  const post = contents => r.call({ postData: { type: 'text/plain', contents } });
  assert.equal(r.call({ postData: { type: 'application/json', contents: '{}' } }).error.code, 'INVALID_REQUEST');
  assert.equal(post('x'.repeat(3000001)).error.code, 'INVALID_REQUEST');
  assert.equal(post('{}').error.code, 'INVALID_INPUT');
  const invalid = post('{no-es-json');
  assert.equal(invalid.ok, false);
  // JSON malformado es una solicitud inválida, incluso en la rama del probe (<=1024).
  assert.equal(invalid.error.code, 'INVALID_REQUEST');
  // Contenido >1024 salta el probe y también se valida antes de llegar al backend.
  assert.equal(post('x'.repeat(2000)).error.code, 'INVALID_REQUEST');
  assert.ok(!JSON.stringify(invalid).includes('SyntaxError'));
});
test('post: lock ocupado rechaza escrituras con BUSY_RETRY sin abrir la base', () => {
  const r = entryRuntime({ properties: ENABLED, locked: true });
  assert.equal(r.request('a'.repeat(64), 'clients.create', { first_name: 'A', last_name: 'B', phone: '1' }).error.code, 'BUSY_RETRY');
  assert.ok(r.lockState.attempts >= 1);
});
test('post: el detalle se abre con lecturas paralelas sin competir por el lock', () => {
  // Otra ejecución (una escritura) retiene el lock: las lecturas deben responder igual.
  const r = imagesRuntime({}, { locked: true });
  assert.equal(r.request(r.token, 'repairs.get', { id: 'repair-1' }).data.version, 1);
  assert.deepEqual(r.request(r.token, 'diagnoses.list', { id: 'repair-1' }).data, []);
  assert.deepEqual(r.request(r.token, 'images.list', { id: 'repair-1' }).data, { items: [] });
  assert.equal(r.lockState.attempts, 0);
  // auth.me tampoco lo intenta.
  assert.equal(r.request('b'.repeat(64), 'auth.me').error.code, 'UNAUTHENTICATED');
  assert.equal(r.lockState.attempts, 0);
});
test('post: las escrituras siguen siendo exclusivas bajo el lock', () => {
  const held = imagesRuntime({}, { locked: true });
  const denied = held.request(held.token, 'repairs.update', { id: 'repair-1', version: 1, estimated_cost: 10 });
  assert.equal(denied.error.code, 'BUSY_RETRY');
  assert.ok(held.lockState.attempts >= 1);
  // Nada se aplicó: la versión sigue igual.
  assert.equal(held.tables.get('Reparaciones')[1][SCHEMA.Reparaciones.indexOf('version')], 1);
  const free = imagesRuntime();
  assert.equal(free.request(free.token, 'repairs.update', { id: 'repair-1', version: 1, estimated_cost: 10 }).data.version, 2);
  assert.equal(free.lockState.acquisitions, 1);
});
test('health responde sin configuración ni datos', () => {
  const r = entryRuntime();
  assert.deepEqual(JSON.parse(r.entry.health().text), { ok: true, service: 'repara', version: 1 });
});
test('images.upload: API key ausente no sube, no deja intención y no bloquea', () => {
  const r = imagesRuntime();
  assert.equal(r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: png }).error.code, 'CONFIGURATION_REQUIRED');
  assert.equal(r.tables.get('Reparaciones')[1][SCHEMA.Reparaciones.indexOf('version')], 1);
  const changes = SCHEMA.Actividad.indexOf('changes');
  assert.ok(!r.tables.get('Actividad').slice(1).some(row => JSON.parse(row[changes]).phase === 'prepared'));
  // La subida fallida no bloquea la siguiente escritura.
  const updated = r.request(r.token, 'repairs.update', { id: 'repair-1', version: 1, estimated_cost: 10 });
  assert.equal(updated.ok, true);
  assert.equal(updated.data.version, 2);
});
test('images.upload: subida simulada devuelve la URL sin exponer la clave ni delete_url', () => {
  const r = imagesRuntime({ IMGBB_API_KEY: 'test-imgbb-key' });
  r.setUpload((url, options) => {
    assert.equal(url, 'https://api.imgbb.com/1/upload');
    assert.equal(options.method, 'post');
    assert.equal(options.followRedirects, false);
    assert.equal(options.payload.key, 'test-imgbb-key');
    assert.equal(options.payload.image, png);
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, data: { url: 'https://i.ibb.co/ficticio/foto.png', delete_url: 'https://i.ibb.co/borrar/secreto' } }) };
  });
  const response = r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: png });
  assert.deepEqual(response, { ok: true, data: { url: 'https://i.ibb.co/ficticio/foto.png', repair_id: 'repair-1', version: 2 } });
  assert.ok(!JSON.stringify(response).includes('test-imgbb-key'));
  assert.ok(!JSON.stringify(response).includes('delete_url'));
  const upload = r.tables.get('Actividad').slice(1).find(row => row[SCHEMA.Actividad.indexOf('action')] === 'images.upload');
  assert.deepEqual(r.request(r.token, 'images.list', { id: 'repair-1' }).data, { items: [{ id: upload[SCHEMA.Actividad.indexOf('id')], url: 'https://i.ibb.co/ficticio/foto.png', repair_id: 'repair-1', version: 2 }] });
  assert.equal(r.request(r.token, 'repairs.get', { id: 'repair-1' }).data.version, 2);
});
test('images.upload: contenido inválido se rechaza sin dejar intención ni bloquear', () => {
  for (const image of ['no-es-base64!', Buffer.from('texto plano').toString('base64')]) {
    const r = imagesRuntime({ IMGBB_API_KEY: 'test-imgbb-key' });
    r.setUpload(() => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, data: { url: 'https://i.ibb.co/ficticio/foto.png' } }) }));
    assert.equal(r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image }).error.code, 'INVALID_IMAGE');
    assert.equal(r.tables.get('Reparaciones')[1][SCHEMA.Reparaciones.indexOf('version')], 1);
    const changes = SCHEMA.Actividad.indexOf('changes');
    assert.ok(!r.tables.get('Actividad').slice(1).some(row => JSON.parse(row[changes]).phase === 'prepared'));
    // La subida válida siguiente funciona: la imagen inválida no bloqueó el ledger.
    const uploaded = r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: png });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.data.version, 2);
  }
});
test('images.upload: fallo del proveedor se traduce sin filtrar su detalle', () => {
  const r = imagesRuntime({ IMGBB_API_KEY: 'test-imgbb-key' });
  r.setUpload(() => ({ getResponseCode: () => 500, getContentText: () => 'detalle interno del proveedor' }));
  const failed = r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: png });
  assert.equal(failed.error.code, 'IMAGE_UPLOAD_FAILED');
  assert.ok(!JSON.stringify(failed).includes('detalle interno del proveedor'));
});
test('images.upload: base64 de longitud inválida responde INVALID_IMAGE, no un fallo del servicio', () => {
  const r = imagesRuntime({ IMGBB_API_KEY: 'test-imgbb-key' });
  // 'abc' cumple el alfabeto pero no es decodificable: antes lanzaba una excepción genérica.
  assert.equal(r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: 'abc' }).error.code, 'INVALID_IMAGE');
  assert.equal(r.tables.get('Reparaciones')[1][SCHEMA.Reparaciones.indexOf('version')], 1);
  const changes = SCHEMA.Actividad.indexOf('changes');
  assert.ok(!r.tables.get('Actividad').slice(1).some(row => JSON.parse(row[changes]).phase === 'prepared'));
});
test('images.upload: respuesta del proveedor ilegible o con otra forma se traduce a IMAGE_UPLOAD_FAILED', () => {
  for (const body of ['no-es-json', 'null', JSON.stringify({ success: true, data: null }), JSON.stringify({ success: true, data: { url: 'https://otro.example/foto.png' } })]) {
    const r = imagesRuntime({ IMGBB_API_KEY: 'test-imgbb-key' });
    r.setUpload(() => ({ getResponseCode: () => 200, getContentText: () => body }));
    const failed = r.request(r.token, 'images.upload', { repair_id: 'repair-1', version: 1, image: png });
    assert.equal(failed.error.code, 'IMAGE_UPLOAD_FAILED');
    assert.ok(!JSON.stringify(failed).includes('no-es-json'));
    assert.equal(r.tables.get('Reparaciones')[1][SCHEMA.Reparaciones.indexOf('version')], 1);
  }
});
test('images.upload: fallo de escritura tras la subida conserva la URL huérfana en el ledger', () => {
  const f = fixture(); const repair = f.create(); const requestId = randomUUID();
  f.fail('Reparaciones');
  assert.throws(() => f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' }, requestId), /simulated-write-failure/);
  f.fail('');
  const entries = f.tables.Actividad.filter(row => row.action === 'images.upload');
  assert.equal(entries.length, 1);
  const prepared = JSON.parse(entries[0].changes);
  assert.equal(prepared.phase, 'prepared');
  assert.equal(prepared.audit.image_url, 'https://i.ibb.co/ficticio/image.png');
  // Reintento con el mismo request_id: se rechaza antes de subir o aplicar de nuevo.
  denies(() => f.invoke(f.a.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' }, requestId), 'RECOVERY_REQUIRED');
  assert.equal(f.tables.Actividad.filter(row => row.action === 'images.upload').length, 1);
  assert.equal(f.invoke(f.a.token, 'repairs.get', { id: repair.id }).version, 1);
});

// --- Latencia: apertura perezosa, caché por solicitud y caché de sesión ---

test('post: las solicitudes rechazadas antes de autenticar no abren la planilla', () => {
  const r = entryRuntime({ properties: { ...ENABLED, SPREADSHEET_ID: 'test-sheet' } });
  const nonce = randomUUID();
  r.call({ postData: { type: 'text/plain;charset=utf-8', contents: JSON.stringify({ action: 'transport.probe', nonce }) } });
  assert.equal(r.request(undefined, 'auth.me').error.code, 'UNAUTHENTICATED');
  assert.equal(r.request('no-es-un-token', 'auth.me').error.code, 'UNAUTHENTICATED');
  assert.equal(r.request(undefined, 'accion.desconocida').error.code, 'UNAUTHENTICATED');
  assert.equal(r.counts.opens, 0);
  assert.deepEqual(r.counts.reads, {});
  // Con formato válido sí se consulta Sessions para saber si el token existe.
  assert.equal(r.request('a'.repeat(64), 'auth.me').error.code, 'UNAUTHENTICATED');
  assert.equal(r.counts.opens, 1);
});

test('post: auth.me solo lee las hojas que necesita y valida encabezados al leer', () => {
  const r = imagesRuntime();
  r.resetCounts();
  assert.equal(r.request(r.token, 'auth.me').ok, true);
  assert.deepEqual(Object.keys(r.counts.reads).sort(), ['Sessions', 'Usuarios']);
  // Segunda solicitud dentro del TTL: la sesión cacheada evita releer Sessions.
  r.resetCounts();
  assert.equal(r.request(r.token, 'auth.me').ok, true);
  assert.deepEqual(Object.keys(r.counts.reads), ['Usuarios']);
  // El encabezado se valida al leer cada hoja: una hoja no usada no bloquea auth.me...
  r.tables.get('Clientes')[0][0] = 'columna-inesperada';
  assert.equal(r.request(r.token, 'auth.me').ok, true);
  // ...pero la acción que la lee sí falla.
  assert.equal(r.request(r.token, 'clients.search', { query: 'Cliente' }).error.code, 'SCHEMA_MISMATCH');
});

test('post: una escritura no relee la hoja completa para ubicar la fila', () => {
  const r = imagesRuntime();
  r.request(r.token, 'auth.me');
  r.resetCounts();
  assert.equal(r.request(r.token, 'repairs.update', { id: 'repair-1', version: 1, estimated_cost: 10 }).ok, true);
  // Una lectura por hoja: Reparaciones (búsqueda) y Actividad (primera escritura del ledger).
  assert.equal(r.counts.reads.Reparaciones, 1);
  assert.equal(r.counts.reads.Actividad, 1);
  assert.equal(r.counts.reads.Sessions, undefined);
});

test('caché de sesión: vence a los 60 s, y logout y desactivación la invalidan', () => {
  // Vencimiento del TTL: dentro de la ventana documentada una revocación directa no se ve.
  const r = imagesRuntime();
  assert.equal(r.request(r.token, 'auth.me').ok, true);
  r.tables.get('Sessions')[1][SCHEMA.Sessions.indexOf('revoked_at')] = new Date().toISOString();
  assert.equal(r.request(r.token, 'auth.me').ok, true); // ventana documentada (máx. 60 s)
  r.advanceCache(60000);
  assert.equal(r.request(r.token, 'auth.me').error.code, 'UNAUTHENTICATED');

  // Logout revoca y elimina la entrada del token: sin ventana.
  const out = imagesRuntime();
  assert.equal(out.request(out.token, 'auth.me').ok, true);
  assert.equal(out.request(out.token, 'auth.logout').ok, true);
  assert.equal(out.request(out.token, 'auth.me').error.code, 'UNAUTHENTICATED');

  // Desactivación: la fila del usuario se revalida en cada solicitud.
  const disabled = imagesRuntime();
  assert.equal(disabled.request(disabled.token, 'auth.me').ok, true);
  disabled.tables.get('Usuarios')[1][SCHEMA.Usuarios.indexOf('active')] = false;
  assert.equal(disabled.request(disabled.token, 'auth.me').error.code, 'UNAUTHENTICATED');
});

test('caché de sesión: cada token solo recibe su propio usuario y uno inválido no hereda entradas', () => {
  const r = imagesRuntime();
  const now = Date.now(), stamp = new Date(now).toISOString(), token = 'b'.repeat(64);
  r.seed('Usuarios', { id: 'user-tech', email: 'tech@example.test', role: 'technician', active: true, password_hash: '', password_salt: '', password_algorithm: 'pbkdf2-sha256-v1', password_parameters: '{}', created_at: stamp, version: 1 });
  r.seed('Sessions', { id: 'session-2', user_id: 'user-tech', token_hash: hash(token), created_at: stamp, expires_at: new Date(now + 43200000).toISOString(), revoked_at: '' });
  assert.equal(r.request(token, 'auth.me').data.id, 'user-tech');
  assert.equal(r.request(r.token, 'auth.me').data.id, 'user-admin');
  assert.equal(r.request('c'.repeat(64), 'auth.me').error.code, 'UNAUTHENTICATED');
});
