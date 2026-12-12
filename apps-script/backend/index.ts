import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Backend, Fault, ensure, isReadAction, type Cache, type Row, type Store, type Table } from './domain';

declare const REPARA_SCHEMA_: Readonly<Record<string, readonly string[]>>;
const ITERATIONS = 600000;
const AUTH_MARKER = 'pbkdf2-sha256-v1:600000:32';
const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
const bytes = (value: string) => Uint8Array.from(Utilities.newBlob(value).getBytes(), value => value & 255);
function derive(value: string, salt: string) { return hex(pbkdf2(sha256, bytes(value), bytes(salt), { c: ITERATIONS, dkLen: 32 })); }
const properties = () => PropertiesService.getScriptProperties();
/** Serializes requests that may mutate Sheets; pure reads bypass it in post(). */
function lock<T>(operation: () => T): T {
  const guard = LockService.getScriptLock();
  ensure(guard.tryLock(1000), 'BUSY_RETRY');
  try { return operation(); } finally { guard.releaseLock(); }
}
/**
 * Abre la planilla y comprueba que sea privada y tenga las ocho hojas.
 * Los encabezados se validan al leer cada hoja (Store.all): antes se leían los
 * ocho encabezados en cada solicitud, incluso en las que fallaban sin token.
 * `spreadsheetId` evita releer la propiedad cuando el llamador ya la tiene.
 */
function database(ownerOnly = false, spreadsheetId?: string) {
  const id = spreadsheetId ?? properties().getProperty('SPREADSHEET_ID');
  ensure(id && /^[A-Za-z0-9_-]+$/.test(id), 'CONFIGURATION_REQUIRED');
  const file = DriveApp.getFileById(id);
  ensure(file.getSharingAccess() === DriveApp.Access.PRIVATE, 'RESTRICT_SHEET_ACCESS');
  if (ownerOnly) {
    const owner = file.getOwner();
    ensure(owner && Session.getActiveUser().getEmail() && Session.getActiveUser().getEmail() === owner.getEmail(), 'OWNER_REQUIRED');
  }
  const db = SpreadsheetApp.openById(id);
  ensure(db.getSheets().length === 8, 'SCHEMA_NOT_READY');
  return db;
}
/**
 * `open` se ejecuta recién en el primer acceso a datos: una solicitud que falla
 * antes (token ausente o inválido, JSON inválido, acción desconocida sin sesión)
 * no paga la apertura de la planilla ni las llamadas de Drive.
 *
 * Caché por solicitud: la instancia vive una sola ejecución, así que nunca sirve
 * datos de otra. Cada hoja se lee una vez y las escrituras actualizan la entrada
 * solo después de confirmarse, para que put/remove no vuelvan a leer la hoja
 * completa. Las mutaciones corren bajo ScriptLock y las lecturas no escriben.
 */
function store(open: () => GoogleAppsScript.Spreadsheet.Spreadsheet): Store {
  let db: GoogleAppsScript.Spreadsheet.Spreadsheet | undefined;
  const spreadsheet = () => (db ??= open());
  const rows = new Map<Table, Row[]>();
  const sheet = (table: Table) => { const result = spreadsheet().getSheetByName(table); ensure(result, 'SCHEMA_NOT_READY'); return result; };
  const read = (table: Table): Row[] => {
    const target = sheet(table), columns = REPARA_SCHEMA_[table];
    const last = target.getLastRow();
    ensure(last >= 1 && target.getLastColumn() === columns.length, 'SCHEMA_NOT_READY');
    const values = target.getRange(1, 1, last, columns.length).getValues();
    ensure(columns.every((column, index) => values[0][index] === column), 'SCHEMA_MISMATCH');
    return values.slice(1).map(line => Object.fromEntries(columns.map((column, index) => [column, line[index] instanceof Date ? line[index].toISOString() : line[index]])));
  };
  const all = (table: Table): Row[] => {
    let cached = rows.get(table);
    if (!cached) { cached = read(table); rows.set(table, cached); }
    return cached;
  };
  return {
    all, now: () => Date.now(), id: () => Utilities.getUuid(),
    hash: value => hex(sha256(bytes(value))), password: derive,
    put(table, row) {
      const target = sheet(table), columns = REPARA_SCHEMA_[table], key = table === 'Configuración' ? 'key' : 'id';
      const cached = all(table), found = cached.findIndex(previous => previous[key] === row[key]);
      const position = found < 0 ? target.getLastRow() + 1 : found + 2;
      // Apostrofar cadenas evita fórmulas inyectadas por nombres, teléfonos o diagnósticos.
      const values = columns.map(column => {
        const value = row[column] ?? '';
        return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
      });
      target.getRange(position, 1, 1, columns.length).setValues([values]);
      // Solo tras una escritura confirmada: si setValues falla, la caché sigue
      // reflejando la hoja y el reintento o la recuperación no leen datos inventados.
      const written: Row = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
      if (found < 0) cached.push(written); else cached[found] = written;
      SpreadsheetApp.flush();
    },
    remove(table, id) {
      const cached = all(table), index = cached.findIndex(row => row.id === id);
      ensure(index >= 0, 'NOT_FOUND'); sheet(table).deleteRow(index + 2); cached.splice(index, 1); SpreadsheetApp.flush();
    },
    upload: uploadImage,
  };
}
/** CacheService compartida entre ejecuciones: solo guarda la validación de sesión. */
function scriptCache(): Cache {
  let cache: GoogleAppsScript.Cache.Cache | undefined;
  const service = () => (cache ??= CacheService.getScriptCache());
  return { get: key => service().get(key), put: (key, value, seconds) => service().put(key, value, seconds), remove: key => service().remove(key) };
}
/** Privado: el router comprueba la asignación vigente antes de invocarlo. */
function uploadImage(image: string): string {
  // Longitud múltiplo de 4: base64Decode lanzaría una excepción genérica con un valor
  // que solo falla al decodificar; el contrato debe responder INVALID_IMAGE.
  ensure(typeof image === 'string' && image.length > 0 && image.length <= 2800000 && image.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image), 'INVALID_IMAGE');
  const raw = Utilities.base64Decode(image).map(value => value & 255);
  const png = raw[0] === 137 && raw[1] === 80 && raw[2] === 78 && raw[3] === 71;
  const jpeg = raw[0] === 255 && raw[1] === 216 && raw[2] === 255;
  ensure((png || jpeg) && raw.length <= 2 * 1024 * 1024, 'INVALID_IMAGE');
  const key = properties().getProperty('IMGBB_API_KEY'); ensure(key, 'CONFIGURATION_REQUIRED');
  // La clave va en el cuerpo del POST; jamás en URL, respuestas o registros.
  const response = UrlFetchApp.fetch('https://api.imgbb.com/1/upload', { method: 'post', payload: { key, image }, muteHttpExceptions: true, followRedirects: false });
  ensure(response.getResponseCode() === 200, 'IMAGE_UPLOAD_FAILED');
  // Una respuesta ilegible o con otra forma se traduce al código propio: nunca se
  // propaga un TypeError del parseo ni el detalle del proveedor.
  let payload: { success?: unknown; data?: { url?: unknown } } | null = null;
  try {
    const parsed: unknown = JSON.parse(response.getContentText());
    payload = parsed && typeof parsed === 'object' ? parsed as { success?: unknown; data?: { url?: unknown } } : null;
  } catch { throw new Fault('IMAGE_UPLOAD_FAILED'); }
  const url = payload?.data?.url;
  ensure(payload?.success === true && typeof url === 'string' && /^https:\/\/i\.ibb\.co\//.test(url), 'IMAGE_UPLOAD_FAILED');
  return url; // Nunca devolver delete_url ni la respuesta cruda del proveedor.
}
function json(value: unknown) { return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON); }
/** JSON malformado es una solicitud inválida, no una caída del servicio. */
function parse(contents: string): unknown {
  try { return JSON.parse(contents); } catch { throw new Fault('INVALID_REQUEST'); }
}
export function post(event: GoogleAppsScript.Events.DoPost) {
  try {
    // Prueba de transporte sin datos reales ni credenciales, previa a habilitar la API.
    if (event?.postData?.type?.split(';')[0] === 'text/plain' && typeof event.postData.contents === 'string' && event.postData.contents.length <= 1024) {
      const probe = parse(event.postData.contents) as { action?: unknown; nonce?: unknown } | null;
      if (probe?.action === 'transport.probe') {
        ensure(typeof probe.nonce === 'string' && /^[a-f0-9-]{36}$/.test(probe.nonce), 'INVALID_REQUEST');
        return json({ ok: true, data: { nonce: probe.nonce } });
      }
    }
    // Una sola lectura de propiedades por solicitud (antes: una llamada por clave).
    const config = properties().getProperties();
    ensure(config.AUTH_BENCHMARK === AUTH_MARKER, 'AUTH_VALIDATION_REQUIRED');
    ensure(config.TRANSPORT_VALIDATED === 'true' && config.API_ENABLED === 'true', 'API_NOT_ENABLED');
    ensure(event?.postData?.type?.split(';')[0] === 'text/plain' && typeof event.postData.contents === 'string' && event.postData.contents.length <= 3000000, 'INVALID_REQUEST');
    const request = parse(event.postData.contents);
    // La planilla se abre de forma perezosa dentro de execute(): si la solicitud se
    // rechaza antes de necesitar datos, no hay llamadas a Drive ni a Sheets.
    const backend = new Backend(store(() => database(false, config.SPREADSHEET_ID)), scriptCache());
    const run = () => backend.execute(request);
    // Pure reads never write to Sheets, so they skip ScriptLock: the UI opens a
    // repair detail with repairs.get, diagnoses.list and images.list in parallel,
    // and serializing them produced spurious BUSY_RETRY. Mutations (login, logout,
    // writes) keep the lock so the prepared/committed ledger, idempotent retries,
    // recovery and version checks stay mutually exclusive. A read can overlap an
    // in-flight write and briefly observe an intermediate state, but it never
    // applies changes and revalidates authorization on every call.
    // A longer waitLock was rejected: it only shrinks the race window, still
    // serializes independent reads, and any fixed bound can be exceeded by a slow
    // write (for example, an ImgBB upload).
    const action = request && typeof request === 'object' && !Array.isArray(request) ? (request as { action?: unknown }).action : undefined;
    return json({ ok: true, data: isReadAction(action) ? run() : lock(run) });
  } catch (error) {
    // Nunca registrar eventos, contraseñas, tokens ni excepciones de Google/ImgBB.
    return json({ ok: false, error: { code: error instanceof Fault ? error.code : 'SERVICE_UNAVAILABLE' } });
  }
}
export function health() { return json({ ok: true, service: 'repara', version: 1 }); }
export function benchmark() {
  database(true);
  const start = Date.now();
  const actual = derive('password', 'salt');
  // Vector calculado independientemente con Node/OpenSSL, nunca con una contraseña real.
  ensure(actual === '669cfe52482116fda1aa2cbe409b2f56c8e4563752b7a28f6eaab614ee005178', 'KDF_VECTOR_FAILED');
  const elapsed = Date.now() - start;
  ensure(elapsed < 20000, 'KDF_RUNTIME_TOO_SLOW');
  properties().setProperty('AUTH_BENCHMARK', AUTH_MARKER);
  console.log(JSON.stringify({ kdf_vector_passed: true, iterations: ITERATIONS, elapsed_ms: elapsed, api_enabled: false }));
}
export function bootstrap() {
  return lock(() => {
    const db = database(true);
    ensure(properties().getProperty('AUTH_BENCHMARK') === AUTH_MARKER, 'AUTH_VALIDATION_REQUIRED');
    const address = properties().getProperty('INITIAL_ADMIN_EMAIL');
    const secret = properties().getProperty('INITIAL_ADMIN_PASSWORD');
    ensure(address && secret, 'INITIAL_ADMIN_REQUIRED');
    new Backend(store(() => db)).bootstrap(address, secret);
    properties().deleteProperty('INITIAL_ADMIN_PASSWORD');
    properties().deleteProperty('INITIAL_ADMIN_EMAIL');
    console.log('REPARA_ADMIN_CREATED');
  });
}
