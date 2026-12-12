import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import ts from '../../node_modules/typescript/lib/typescript.js';
const source = readFileSync(new URL('../backend/domain.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { Backend } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = (value, salt) => hash(value + ':' + salt); // Puerto de KDF para reglas; el KDF real se prueba en backend.test.mjs.
const TABLES = ['Usuarios', 'Técnicos', 'Clientes', 'Reparaciones', 'Diagnósticos', 'Actividad', 'Configuración', 'Sessions'];
const HOUR = 60 * 60 * 1000;
function fixture() {
  const tables = Object.fromEntries(TABLES.map(name => [name, []]));
  let now = Date.parse('2026-11-11T12:00:00Z');
  let fail = '';
  const store = {
    all: table => structuredClone(tables[table]), now: () => now, id: randomUUID, hash, password: secret,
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
  const user = invoke(admin, 'users.create', { email: 'a@example.test', password: 'secret-tech', role: 'technician' });
  const tech = invoke(admin, 'technicians.create', { user_id: user.id, display_name: 'Técnico A' });
  const token = backend.login({ email: 'a@example.test', password: 'secret-tech' }).token;
  const client = invoke(token, 'clients.create', { first_name: 'Cliente', last_name: 'Ficticio', phone: '+593000000' });
  const create = (extra = {}, request_id) => invoke(token, 'repairs.create', { client_id: client.id, device_type: 'smartphone', device: 'Equipo', reported_issue: 'No enciende', ...extra }, request_id);
  return { tables, store, backend, admin, user, tech, token, client, create, invoke, advance: ms => { now += ms; }, fail: table => { fail = table; } };
}
const denies = (fn, code) => assert.throws(fn, error => error.code === code);

test('una fila de Actividad corrupta se omite con advertencia en las lecturas', () => {
  const f = fixture();
  const repair = f.create();
  f.invoke(f.token, 'images.upload', { repair_id: repair.id, version: 1, image: 'ficticio' });
  f.tables.Actividad.find(row => row.action === 'images.upload').changes = '{json invalido';
  // Instancia nueva: garantiza releer la tabla sin depender de la caché por solicitud.
  const backend = new Backend(f.store);
  const invoke = (action, data = {}) => backend.execute({ token: f.token, action, data, request_id: randomUUID() });
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    assert.deepEqual(invoke('images.list', { id: repair.id }), { items: [] });
    const activity = invoke('activity.list');
    assert.ok(activity.items.length > 0);
    assert.ok(!activity.items.some(item => item.action === 'images.upload'));
  } finally { console.log = original; }
  assert.ok(logs.some(line => line.includes('ACTIVITY_ROW_SKIPPED')));
  // La advertencia no filtra el payload corrupto.
  assert.ok(!logs.join(' ').includes('json invalido'));
});

test('una fila ilegible bloquea escrituras solo hasta vencer el plazo y conserva la evidencia', () => {
  const f = fixture();
  f.tables.Actividad[0].changes = '{json invalido';
  const backend = new Backend(f.store);
  const invoke = (action, data = {}) => backend.execute({ token: f.token, action, data, request_id: randomUUID() });
  const data = { first_name: 'Nuevo', last_name: 'Cliente', phone: '1' };
  denies(() => invoke('clients.create', data), 'RECOVERY_REQUIRED');
  f.advance(HOUR);
  assert.equal(invoke('clients.create', data).first_name, 'Nuevo');
  assert.equal(f.tables.Actividad[0].changes, '{json invalido');
});

test('prepared vencida se abandona sin re-aplicar la operación', () => {
  const f = fixture();
  const requestId = randomUUID();
  const data = { client_id: f.client.id, device_type: 'tablet', device: 'Tableta', reported_issue: 'Pantalla' };
  f.fail('Reparaciones');
  assert.throws(() => f.invoke(f.token, 'repairs.create', data, requestId), /simulated-write-failure/);
  f.fail('');
  // Fresca: bloquea cualquier otra escritura.
  denies(() => f.invoke(f.token, 'repairs.create', data), 'RECOVERY_REQUIRED');
  f.advance(HOUR);
  // Vencida: se abandona y la nueva solicitud puede escribir.
  assert.equal(f.invoke(f.token, 'repairs.create', data).device_type, 'tablet');
  const abandoned = f.tables.Actividad.filter(row => JSON.parse(row.changes).phase === 'abandoned');
  assert.equal(abandoned.length, 1);
  assert.ok(JSON.parse(abandoned[0].changes).audit);
  assert.equal(JSON.parse(abandoned[0].changes).fingerprint, hash(JSON.stringify({ action: 'repairs.create', data })));
  // Reintento con el mismo request_id: nunca se aplica dos veces.
  denies(() => f.invoke(f.token, 'repairs.create', data, requestId), 'RECOVERY_REQUIRED');
  assert.equal(f.tables.Reparaciones.length, 1);
});

test('activity.list solo muestra movimientos confirmados, no filas prepared ni abandoned', () => {
  const f = fixture();
  f.create();
  const requestId = randomUUID();
  f.fail('Reparaciones');
  assert.throws(() => f.create({}, requestId), /simulated-write-failure/);
  f.fail('');
  const backend = new Backend(f.store);
  const invoke = (action, data = {}) => backend.execute({ token: f.admin, action, data, request_id: randomUUID() });
  const rowsIn = phase => f.tables.Actividad.filter(row => JSON.parse(row.changes).phase === phase).map(row => row.id);
  const [preparedId] = rowsIn('prepared');
  assert.ok(preparedId);
  // Una fila prepared puede pertenecer a una escritura en curso: no se anuncia como movimiento.
  assert.ok(!invoke('activity.list').items.some(item => item.id === preparedId));
  // Vencida se abandona en la siguiente escritura y tampoco se muestra.
  f.advance(HOUR);
  invoke('clients.create', { first_name: 'Nuevo', last_name: 'Cliente', phone: '1' });
  assert.ok(rowsIn('abandoned').includes(preparedId));
  assert.ok(!invoke('activity.list').items.some(item => item.id === preparedId));
  // Los movimientos confirmados siguen visibles.
  assert.ok(invoke('activity.list').items.some(item => item.action === 'repairs.create'));
});

test('un reintento con ledger ilegible exige recuperación y no duplica', () => {
  const f = fixture();
  const requestId = randomUUID();
  const data = { first_name: 'Idem', last_name: 'Ficticio', phone: '000' };
  f.invoke(f.token, 'clients.create', data, requestId);
  f.tables.Actividad.find(row => row.id === f.user.id + ':' + requestId).changes = '{corrupto';
  const before = f.tables.Clientes.length;
  denies(() => new Backend(f.store).execute({ token: f.token, action: 'clients.create', data, request_id: requestId }), 'RECOVERY_REQUIRED');
  assert.equal(f.tables.Clientes.length, before);
});

test('la caché por solicitud se invalida en cada escritura', () => {
  const f = fixture();
  const repair = f.create();
  // Sin invalidación, la segunda actualización leería la versión 1 cacheada y daría CONFLICT.
  f.invoke(f.token, 'repairs.update', { id: repair.id, version: 1, estimated_cost: 10 });
  assert.equal(f.invoke(f.token, 'repairs.update', { id: repair.id, version: 2, estimated_cost: 20 }).estimated_cost, 20);
  assert.equal(f.invoke(f.token, 'repairs.get', { id: repair.id }).version, 3);
  assert.equal(f.invoke(f.admin, 'clients.list').items.length, 1);
  f.invoke(f.token, 'clients.create', { first_name: 'Otro', last_name: 'Cliente', phone: '2' });
  assert.equal(f.invoke(f.admin, 'clients.list').items.length, 2);
});

test('un contador de intentos corrupto se reinicia en vez de romper el login', () => {
  const f = fixture();
  // Configuración se indexa por `key`: se corrompe la fila existente, no se duplica.
  f.tables.Configuración.push({ key: 'security:login:global', value: '{corrupto', version: 1 });
  const backend = new Backend(f.store);
  // Un login exitoso funciona con el contador ilegible y no lo reescribe: no consume cupo.
  assert.ok(backend.login({ email: 'admin@example.test', password: 'secret-admin' }).token);
  assert.equal(f.tables.Configuración.find(item => item.key === 'security:login:global').value, '{corrupto');
  // El siguiente fallo reinicia la ventana desde cero en vez de heredar el valor ilegible.
  denies(() => backend.login({ email: 'admin@example.test', password: 'incorrecta' }), 'INVALID_CREDENTIALS');
  assert.deepEqual(JSON.parse(f.tables.Configuración.find(item => item.key === 'security:login:global').value), { start: Date.parse('2026-11-11T12:00:00Z'), count: 1 });
});
test('un login exitoso no consume cupo de intentos', () => {
  const f = fixture();
  // Los logins exitosos del fixture no crean contadores.
  assert.equal(f.tables.Configuración.filter(row => String(row.key).startsWith('security:login:')).length, 0);
  for (let i = 0; i < 4; i++) denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'INVALID_CREDENTIALS');
  assert.ok(f.backend.login({ email: 'a@example.test', password: 'secret-tech' }).token);
  // Si el éxito hubiera consumido, este quinto fallo ya sería RATE_LIMITED.
  denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'INVALID_CREDENTIALS');
  const bucket = f.tables.Configuración.find(row => String(row.key).startsWith('security:login:bucket:'));
  assert.equal(JSON.parse(bucket.value).count, 5);
  // El sexto intento se corta antes de verificar credenciales.
  denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'RATE_LIMITED');
});
test('el límite global cuenta solo fallos y sigue cortando intentos', () => {
  const f = fixture();
  const bucket = address => parseInt(hash(address).slice(0, 2), 16) % 64;
  const emails = [];
  for (let i = 0; emails.length < 8; i++) {
    const candidate = `global${i}@example.test`;
    if (!emails.some(address => bucket(address) === bucket(candidate))) emails.push(candidate);
  }
  // 8 buckets × 5 fallos = 40 globales. Los logins exitosos del fixture no suman.
  for (const address of emails) for (let i = 0; i < 5; i++) denies(() => f.backend.login({ email: address, password: 'incorrecta' }), 'INVALID_CREDENTIALS');
  const global = f.tables.Configuración.find(row => row.key === 'security:login:global');
  assert.equal(JSON.parse(global.value).count, 40);
  // Nuevo fallo desde un bucket limpio: el límite global lo corta antes de verificar.
  let fresh = 'fresh@example.test';
  for (let i = 0; emails.some(address => bucket(address) === bucket(fresh)); i++) fresh = `fresh${i}@example.test`;
  denies(() => f.backend.login({ email: fresh, password: 'incorrecta' }), 'RATE_LIMITED');
});
test('la ventana de 15 minutos reinicia los contadores de intentos', () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'INVALID_CREDENTIALS');
  denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'RATE_LIMITED');
  f.advance(15 * 60 * 1000);
  denies(() => f.backend.login({ email: 'a@example.test', password: 'incorrecta' }), 'INVALID_CREDENTIALS');
});
test('cuenta desactivada responde igual que credenciales inválidas', () => {
  const f = fixture();
  f.invoke(f.admin, 'users.update', { id: f.user.id, version: 1, active: false });
  denies(() => f.backend.login({ email: 'a@example.test', password: 'secret-tech' }), 'INVALID_CREDENTIALS');
  denies(() => f.backend.login({ email: 'no-existe@example.test', password: 'secret-tech' }), 'INVALID_CREDENTIALS');
});
test('cambiar contraseña revoca todas las sesiones del usuario afectado, no las ajenas', () => {
  const f = fixture();
  const second = f.backend.login({ email: 'a@example.test', password: 'secret-tech' }).token;
  f.invoke(f.admin, 'users.password', { id: f.user.id, version: 1, password: 'new-secret-a' });
  denies(() => f.invoke(f.token, 'auth.me'), 'UNAUTHENTICATED');
  denies(() => f.invoke(second, 'auth.me'), 'UNAUTHENTICATED');
  assert.equal(f.invoke(f.admin, 'auth.me').email, 'admin@example.test');
});
test('repairs.create guarda el id canónico del cliente aunque llegue con espacios', () => {
  const f = fixture();
  const repair = f.invoke(f.token, 'repairs.create', { client_id: `  ${f.client.id}  `, device_type: 'smartphone', device: 'Equipo', reported_issue: 'Falla' });
  // Se valida por el id recortado, pero se persiste el id real de la hoja: una relación
  // con espacios rompería comparaciones posteriores (por ejemplo clients.delete).
  assert.equal(repair.client_id, f.client.id);
  assert.equal(f.tables.Reparaciones[0].client_id, f.client.id);
});
