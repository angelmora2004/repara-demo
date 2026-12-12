export type Row = Record<string, string | number | boolean>;
export type Table = 'Usuarios' | 'Técnicos' | 'Clientes' | 'Reparaciones' | 'Diagnósticos' | 'Actividad' | 'Configuración' | 'Sessions';
export interface Store {
  all(table: Table): Row[];
  put(table: Table, row: Row): void;
  remove(table: Table, id: string): void;
  now(): number;
  id(): string;
  hash(value: string): string;
  password(value: string, salt: string): string;
  upload(image: string): string;
}
/** Puerto de caché compartida (CacheService en Apps Script). En pruebas puede omitirse. */
export interface Cache {
  get(key: string): string | null;
  put(key: string, value: string, seconds: number): void;
  remove(key: string): void;
}
export class Fault extends Error { constructor(public code: string) { super(code); } }
export function ensure(condition: unknown, code = 'INVALID_INPUT'): asserts condition {
  if (!condition) throw new Fault(code);
}
export function object(value: unknown): Record<string, unknown> {
  ensure(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
export function fields(value: Record<string, unknown>, names: readonly string[]) {
  ensure(Object.keys(value).every(key => names.includes(key)));
}
export function text(value: unknown, max = 200, min = 1): string {
  ensure(typeof value === 'string');
  const clean = value.trim();
  ensure(clean.length >= min && clean.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(clean));
  return clean;
}
export function email(value: unknown): string {
  const result = text(value, 254).toLowerCase();
  ensure(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result));
  return result;
}
export function password(value: unknown): string {
  ensure(typeof value === 'string' && [...value].length >= 8 && [...value].length <= 256);
  return value; // Nunca recortar, normalizar ni truncar contraseñas.
}
export function money(value: unknown): number | '' {
  if (value === undefined || value === null || value === '') return '';
  ensure(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 9999999.99);
  ensure(Math.abs(value * 100 - Math.round(value * 100)) < 0.000001);
  return Math.round(value * 100) / 100;
}
export function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
const statuses = ['received', 'diagnosing', 'awaiting_approval', 'repairing', 'ready', 'delivered', 'cancelled'];
const devices = ['smartphone', 'tablet', 'laptop', 'desktop', 'smartwatch', 'other'];
// Read-only actions: read() never calls put/remove for these. The entry point skips
// ScriptLock for exactly this set plus auth.me, so it must stay identical to the
// dispatch in execute(); otherwise a write could run without mutual exclusion.
const READ_ACTIONS: readonly string[] = ['clients.search', 'clients.list', 'repairs.list', 'repairs.get', 'repairs.cancellation', 'diagnoses.list', 'images.list', 'dashboard.get', 'activity.list', 'users.list', 'technicians.list', 'settings.list'];
export function isReadAction(value: unknown): boolean {
  const action = typeof value === 'string' ? value.trim() : '';
  return action === 'auth.me' || READ_ACTIONS.includes(action);
}
const H12 = 12 * 60 * 60 * 1000;
// Validación de sesión cacheada. La fila del usuario se revalida en cada solicitud y
// desactivar o cambiar la contraseña incrementa su versión, así que esas revocaciones
// son inmediatas. Logout borra la entrada del token; solo una ejecución concurrente
// que repueble la caché justo después de la revocación puede extender la aceptación
// como máximo este TTL (60 s). El vencimiento de 12 h se comprueba contra el reloj
// actual con los datos cacheados, sin margen.
const SESSION_CACHE_SECONDS = 60;
// Una fila `prepared` solo puede pertenecer a una ejecución viva durante un tiempo acotado.
// Las escrituras corren bajo ScriptLock y Apps Script limita cada ejecución (30 minutos en
// Workspace, 6 en cuentas consumer). Una hora de margen evita reclamar una operación en curso
// incluso durante una revisión manual desde el editor.
const PREPARED_TIMEOUT_MS = 60 * 60 * 1000;
const KDF = 'pbkdf2-sha256-v1';
const PARAMETERS = '{"iterations":600000,"length":32}';
function publicUser(row: Row) { return { id: row.id, email: row.email, role: row.role, active: row.active, version: row.version }; }
const active = (row: Row) => row.active === true || row.active === 'true';
const asId = (value: unknown) => text(value, 100);

export class Backend {
  // Caché por solicitud: evita releer una hoja completa en cada búsqueda. Toda mutación
  // pasa por put/remove, que invalidan la tabla antes de escribir para no servir datos
  // viejos si la escritura falla a medias. Los Row devueltos se tratan como solo lectura.
  private cache = new Map<Table, Row[]>();
  constructor(private store: Store, private sharedCache?: Cache) {}
  private rows(table: Table) {
    let rows = this.cache.get(table);
    if (!rows) { rows = this.store.all(table); this.cache.set(table, rows); }
    return rows;
  }
  private put(table: Table, row: Row) { this.cache.delete(table); this.store.put(table, row); }
  private remove(table: Table, id: string) { this.cache.delete(table); this.store.remove(table, id); }
  private find(table: Table, id: string) { return this.rows(table).find(row => row.id === id); }
  private stamp() { return new Date(this.store.now()).toISOString(); }
  /** Lee `changes` sin confiar en su forma: una fila corrupta no debe tumbar la solicitud. */
  private state(row: Row): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(String(row.changes));
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch { return null; }
  }
  /** Advertencia con metadatos mínimos: nunca payloads, huellas, tokens ni identidades. */
  private warn(code: string, row: Row) {
    console.log(JSON.stringify({ warning: code, action: String(row.action || '').slice(0, 64), created_at: String(row.created_at || '').slice(0, 40) }));
  }
  /**
   * Recuperación del ledger de idempotencia antes de una escritura nueva.
   *
   * Reglas:
   * - Una fila no cerrada (`prepared`, fase desconocida o `changes` ilegible) bloquea
   *   mientras no supere PREPARED_TIMEOUT_MS, porque puede pertenecer a una ejecución viva.
   * - Vencida, se marca `abandoned` conservando fingerprint y audit, y deja de bloquear.
   *   Si el JSON es ilegible no se reescribe (se preserva la evidencia) y solo se registra.
   * - La operación original nunca se re-ejecuta: un reintento con el mismo request_id
   *   sigue devolviendo RECOVERY_REQUIRED hasta la revisión manual del dueño.
   */
  private recover() {
    const now = this.store.now();
    for (const row of this.rows('Actividad')) {
      const state = this.state(row);
      if (state && (state.phase === 'committed' || state.phase === 'abandoned')) continue;
      const created = Date.parse(String(row.created_at));
      // Una fecha ilegible no puede bloquear para siempre: se trata como vencida.
      if (Number.isFinite(created) && now - created < PREPARED_TIMEOUT_MS) throw new Fault('RECOVERY_REQUIRED');
      if (!state) { this.warn('ACTIVITY_ROW_IGNORED', row); continue; }
      this.put('Actividad', { ...row, changes: JSON.stringify({ ...state, phase: 'abandoned', abandoned_at: this.stamp() }) });
      this.warn('ACTIVITY_ROW_ABANDONED', row);
    }
  }
  private admin(user: Row) { ensure(user.role === 'admin', 'FORBIDDEN'); }
  private version(row: Row, input: Record<string, unknown>) {
    ensure(Number.isInteger(input.version) && input.version === Number(row.version), 'CONFLICT');
  }
  /**
   * Client duplicate policy: phone compares by digits only and email trimmed and
   * lowercased (an empty email is ignored). A create rejects any match. An edit
   * ignores its own id and is rejected only when it would conflict with a client
   * it did not already conflict with, so pre-existing historical duplicates stay
   * editable. Historical duplicates are never merged, deleted or migrated.
   */
  private uniqueClient(row: Row | undefined, phone: string, email: string) {
    const rows = this.rows('Clientes');
    const conflicts = (candidate: Row | undefined, candidatePhone: string, candidateEmail: string) => {
      const phoneKey = candidatePhone.replace(/\D/g, '');
      const emailKey = candidateEmail.trim().toLowerCase();
      return new Set(rows.filter(other => other.id !== candidate?.id && (
        String(other.phone ?? '').replace(/\D/g, '') === phoneKey
        || (emailKey !== '' && String(other.email ?? '').trim().toLowerCase() === emailKey)
      )).map(other => String(other.id)));
    };
    const previous = row ? conflicts(row, String(row.phone ?? ''), String(row.email ?? '')) : new Set<string>();
    const next = conflicts(row, phone, email);
    ensure([...next].every(id => previous.has(id)), 'ALREADY_EXISTS');
  }
  private sessionKey(tokenHash: string) { return 'repara:session:' + tokenHash; }
  /** Entrada cacheada: solo identidad y vigencia de la sesión, más la versión del usuario. */
  private cachedSession(tokenHash: string): { user_id: string; created_at: string; expires_at: string; user_version: number } | null {
    try {
      const raw = this.sharedCache?.get(this.sessionKey(tokenHash));
      if (!raw) return null;
      const value = JSON.parse(raw) as Record<string, unknown>;
      return typeof value.user_id === 'string' && typeof value.created_at === 'string'
        && typeof value.expires_at === 'string' && Number.isFinite(value.user_version)
        ? { user_id: value.user_id, created_at: value.created_at, expires_at: value.expires_at, user_version: Number(value.user_version) }
        : null;
    } catch { return null; }
  }
  private actor(token: unknown): Row {
    ensure(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 'UNAUTHENTICATED');
    const tokenHash = this.store.hash(token);
    const now = this.store.now();
    const cached = this.cachedSession(tokenHash);
    if (cached) {
      const created = Date.parse(cached.created_at);
      const expires = Date.parse(cached.expires_at);
      if (Number.isFinite(created) && Number.isFinite(expires) && created <= now && expires === created + H12 && now < expires) {
        const user = this.find('Usuarios', cached.user_id);
        // La fila del usuario nunca se cachea: una cuenta desactivada o con contraseña
        // cambiada incrementa su versión y descarta la entrada en esta misma solicitud.
        if (user && active(user) && ['admin', 'technician'].includes(String(user.role)) && Number(user.version) === cached.user_version) return user;
      }
    }
    const session = this.rows('Sessions').find(row => same(String(row.token_hash), tokenHash));
    ensure(session && !session.revoked_at, 'UNAUTHENTICATED');
    const created = Date.parse(String(session.created_at));
    const expires = Date.parse(String(session.expires_at));
    ensure(Number.isFinite(created) && Number.isFinite(expires) && created <= now
      && expires === created + H12 && now < expires, 'UNAUTHENTICATED');
    const user = this.find('Usuarios', String(session.user_id));
    ensure(user && active(user) && ['admin', 'technician'].includes(String(user.role)), 'UNAUTHENTICATED');
    this.sharedCache?.put(this.sessionKey(tokenHash), JSON.stringify({ user_id: user.id, created_at: session.created_at, expires_at: session.expires_at, user_version: Number(user.version) }), SESSION_CACHE_SECONDS);
    return user;
  }
  private technician(user: Row): Row | undefined {
    return this.rows('Técnicos').find(row => row.user_id === user.id);
  }
  private visible(user: Row, row: Row): boolean {
    return user.role === 'admin' || Boolean(this.technician(user)?.id === row.technician_id);
  }
  private repair(user: Row, id: unknown): Row {
    const row = this.find('Reparaciones', asId(id));
    ensure(row && this.visible(user, row), 'NOT_FOUND');
    return row;
  }
  /**
   * Adds display names derived from the referenced rows. They are never stored:
   * the sheet schema is unchanged and each referenced table is read at most once
   * per request through `rows()`. A missing assignment or row yields an empty name.
   */
  private repairView(row: Row): Row {
    if (!('status' in row) || !('client_id' in row)) return row;
    const technician = row.technician_id ? this.find('Técnicos', String(row.technician_id)) : undefined;
    const client = this.find('Clientes', String(row.client_id));
    const name = (...parts: unknown[]) => parts.map(part => String(part ?? '').trim()).filter(Boolean).join(' ');
    return {
      ...row,
      technician_name: technician ? String(technician.display_name ?? '') : '',
      customer_name: client ? name(client.first_name, client.last_name) : '',
    };
  }
  /** Re-derives names for a replayed repair result: derived fields are never stored in the ledger. */
  private cachedRepair(value: unknown): unknown {
    return value && typeof value === 'object' && !Array.isArray(value) ? this.repairView(value as Row) : value;
  }
  /** Entregada o cancelada: no admite solicitudes de cancelación. */
  private closed(row: Row): boolean { return row.status === 'delivered' || row.status === 'cancelled'; }
  /** Fila committed de Actividad que cierra una reparación (aprobación, rechazo o cancelación directa). */
  private resolved(state: Record<string, unknown>): boolean {
    const audit = state.audit;
    if (!audit || typeof audit !== 'object' || Array.isArray(audit)) return false;
    const after = (audit as Record<string, unknown>).after;
    if (!after || typeof after !== 'object' || Array.isArray(after)) return false;
    const status = (after as Record<string, unknown>).status;
    return status === 'cancelled' || status === 'delivered';
  }
  /**
   * Solicitud de cancelación vigente derivada del ledger de Actividad: no requiere
   * columnas nuevas. La última solicitud committed manda hasta que la resuelva una
   * aprobación, un rechazo o el cierre administrativo de la reparación. El orden del
   * ledger es el orden de escritura bajo ScriptLock.
   */
  private cancellation(repair: Row): { activity_id: string; requested_by: string; requested_at: string } | null {
    if (this.closed(repair)) return null;
    let pending: Row | null = null;
    for (const row of this.rows('Actividad')) {
      if (row.repair_id !== repair.id) continue;
      const state = this.state(row);
      if (!state || state.phase !== 'committed') continue;
      if (row.action === 'repairs.cancel_request') pending = row;
      else if (row.action === 'repairs.cancel_approve' || row.action === 'repairs.cancel_reject' || (row.action === 'repairs.status' && this.resolved(state))) pending = null;
    }
    return pending ? { activity_id: String(pending.id), requested_by: String(pending.actor_id), requested_at: String(pending.created_at) } : null;
  }
  /**
   * Fotografías vigentes de una reparación. `id` es la fila de Actividad de la subida
   * (referencia estable) y `version` la versión de la reparación al subirse. Las bajas
   * no borran filas: se derivan de entradas committed `images.delete`. Solo se proyectan
   * los campos esperados, aunque el ledger se haya editado a mano.
   */
  private images(repair: Row): { items: Row[] } {
    const deleted = new Set<string>();
    const items: Row[] = [];
    for (const row of this.rows('Actividad')) {
      if (row.repair_id !== repair.id) continue;
      if (row.action !== 'images.upload' && row.action !== 'images.delete') continue;
      const state = this.state(row);
      if (!state) { this.warn('ACTIVITY_ROW_SKIPPED', row); continue; }
      if (state.phase !== 'committed') continue;
      if (row.action === 'images.delete') {
        const audit = state.audit;
        if (audit && typeof audit === 'object' && !Array.isArray(audit) && typeof (audit as Record<string, unknown>).image_id === 'string') deleted.add(String((audit as Record<string, unknown>).image_id));
        else this.warn('ACTIVITY_ROW_SKIPPED', row);
        continue;
      }
      const stored = state.result;
      const result = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : null;
      const version = Number(result?.version);
      if (!result || typeof result.url !== 'string' || !Number.isFinite(version)) { this.warn('ACTIVITY_ROW_SKIPPED', row); continue; }
      items.push({ id: row.id, url: result.url, repair_id: repair.id, version });
    }
    return { items: items.filter(item => !deleted.has(String(item.id))) };
  }
  private setting(key: string): Row | undefined { return this.rows('Configuración').find(row => row.key === key); }
  private setSetting(key: string, value: unknown) {
    const previous = this.setting(key);
    this.put('Configuración', { key, value: JSON.stringify(value), version: Number(previous?.version || 0) + 1 });
  }
  /** Estado vigente de un contador de intentos; ventana vencida o valor ilegible cuentan como cero. */
  private attempts(key: string): { start: number; count: number } {
    const now = this.store.now();
    const previous = this.setting(key);
    try {
      const value = JSON.parse(String(previous?.value)) as { start?: unknown; count?: unknown };
      if (Number.isFinite(value?.start) && Number.isFinite(value?.count)) {
        const saved = { start: Number(value.start), count: Number(value.count) };
        if (now < saved.start + 900000) return saved;
      }
    } catch { /* valor ilegible: se reinicia */ }
    return { start: now, count: 0 };
  }
  /**
   * Corte previo a verificar credenciales: si se comprobara después, el límite solo cambiaría
   * el código de error y no frenaría la fuerza bruta.
   */
  private throttle(key: string, maximum: number) {
    ensure(this.attempts(key).count < maximum, 'RATE_LIMITED');
  }
  /** Solo un intento fallido consume cupo: un login exitoso no incrementa ningún contador. */
  private failed(key: string) {
    const state = this.attempts(key);
    this.setSetting(key, { start: state.start, count: state.count + 1 });
  }
  login(data: Record<string, unknown>) {
    fields(data, ['email', 'password']);
    const address = email(data.email);
    const secret = password(data.password);
    const global = 'security:login:global';
    // Límite acotado a 64 buckets: impide crecimiento ilimitado por correos aleatorios.
    const bucket = 'security:login:bucket:' + parseInt(this.store.hash(address).slice(0, 2), 16) % 64;
    // Se corta antes de derivar. Contar solo fallos evita que logins exitosos agoten el cupo,
    // pero un bucket lleno todavía puede rechazar una contraseña correcta durante la ventana
    // (bloqueo dirigido) y 40 fallos pueden bloquear el login global (DoS temporal): ambos son
    // el precio de un throttle duro. Suavizarlo exigiría verificar igual bajo límite, lo que
    // permitiría intentos ilimitados, o señales adicionales (IP, captcha) no disponibles.
    this.throttle(global, 40);
    this.throttle(bucket, 5);
    const account = this.rows('Usuarios').find(row => row.email === address);
    // Siempre se deriva (con sal ficticia si el correo no existe) y siempre se compara:
    // ni el costo ni la respuesta distinguen correo inexistente de contraseña errónea.
    const candidate = this.store.password(secret, String(account?.password_salt || 'repara-dummy-salt-for-unknown-account'));
    const match = same(candidate, String(account?.password_hash || ''));
    if (!account || !active(account) || account.password_algorithm !== KDF || account.password_parameters !== PARAMETERS || !match) {
      // El cupo se registra recién tras comprobar el fallo: un login correcto nunca lo consume.
      this.failed(global);
      this.failed(bucket);
      throw new Fault('INVALID_CREDENTIALS');
    }
    const token = (this.store.id() + this.store.id()).replace(/-/g, '');
    ensure(/^[a-f0-9]{64}$/.test(token), 'SERVICE_UNAVAILABLE');
    const issuedAt = this.store.now();
    const created = new Date(issuedAt).toISOString();
    const expires = new Date(issuedAt + H12).toISOString();
    const tokenHash = this.store.hash(token);
    this.put('Sessions', { id: this.store.id(), user_id: account.id, token_hash: tokenHash, created_at: created, expires_at: expires, revoked_at: '' });
    // La primera auth.me tras el login (y cualquier lectura en el minuto siguiente)
    // no necesita releer Sessions.
    this.sharedCache?.put(this.sessionKey(tokenHash), JSON.stringify({ user_id: account.id, created_at: created, expires_at: expires, user_version: Number(account.version) }), SESSION_CACHE_SECONDS);
    return { token, expires_at: expires, user: publicUser(account) };
  }
  bootstrap(address: string, secret: string) {
    ensure(this.rows('Usuarios').length === 0, 'ALREADY_INITIALIZED');
    const salt = this.store.id() + this.store.id();
    const row = { id: this.store.id(), email: email(address), role: 'admin', active: true,
      password_hash: this.store.password(password(secret), salt), password_salt: salt,
      password_algorithm: KDF, password_parameters: PARAMETERS, created_at: this.stamp(), version: 1 };
    this.put('Usuarios', row);
    return publicUser(row);
  }
  execute(request: unknown): unknown {
    const envelope = object(request);
    fields(envelope, ['action', 'token', 'data', 'request_id']);
    const action = text(envelope.action, 64);
    const data = object(envelope.data ?? {});
    if (action === 'auth.login') return this.login(data);
    const user = this.actor(envelope.token);
    if (action === 'auth.me') { fields(data, []); return publicUser(user); }
    if (action === 'auth.logout') {
      fields(data, []);
      const hash = this.store.hash(String(envelope.token));
      const session = this.rows('Sessions').find(row => same(String(row.token_hash), hash));
      // La validación cacheada pudo autorizar sin leer Sessions: la fila debe existir igualmente.
      ensure(session, 'UNAUTHENTICATED');
      this.put('Sessions', { ...session, revoked_at: this.stamp() });
      // Revocación inmediata también para la validación cacheada de este token.
      this.sharedCache?.remove(this.sessionKey(hash));
      return { logged_out: true };
    }
    if (READ_ACTIONS.includes(action)) return this.read(user, action, data);
    const writes = ['clients.create', 'clients.update', 'clients.delete', 'repairs.create', 'repairs.update', 'repairs.assign', 'repairs.status', 'repairs.cancel_request', 'repairs.cancel_approve', 'repairs.cancel_reject', 'repairs.delete', 'diagnoses.create', 'users.create', 'users.update', 'users.password', 'technicians.create', 'technicians.update', 'settings.set', 'images.upload', 'images.delete'];
    ensure(writes.includes(action), 'FORBIDDEN');
    const requestId = text(envelope.request_id, 80);
    ensure(/^[A-Za-z0-9_-]{16,80}$/.test(requestId));
    const id = String(user.id) + ':' + requestId;
    const fingerprint = this.store.hash(JSON.stringify({ action, data }));
    const previous = this.find('Actividad', id);
    if (previous) {
      const state = this.state(previous);
      // Un ledger ilegible no se puede verificar: exige revisión, nunca se re-aplica.
      ensure(state, 'RECOVERY_REQUIRED');
      ensure(previous.action === action && state.fingerprint === fingerprint, 'CONFLICT');
      ensure(state.phase === 'committed', 'RECOVERY_REQUIRED');
      // Revalidar alcance actual incluso en reintentos de una reparación reasignada.
      if (previous.repair_id && user.role !== 'admin') this.repair(user, previous.repair_id);
      return previous.entity === 'Reparaciones' ? this.cachedRepair(state.result) : state.result;
    }
    // Una escritura incompleta exige revisión; vencida se abandona en vez de bloquear siempre.
    this.recover();
    return this.write(user, action, data, { id, fingerprint });
  }
  private page(rows: Row[], data: Record<string, unknown>) {
    const offset = data.offset ?? 0, limit = data.limit ?? 30;
    ensure(Number.isInteger(offset) && Number(offset) >= 0 && Number.isInteger(limit) && Number(limit) > 0 && Number(limit) <= 100);
    const start = Number(offset), count = Number(limit);
    return { items: rows.slice(start, start + count), next_offset: start + count < rows.length ? start + count : null };
  }
  private read(user: Row, action: string, data: Record<string, unknown>): unknown {
    if (action === 'clients.search') {
      fields(data, ['query', 'offset', 'limit']);
      const query = text(data.query, 100, 2).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const rows = this.rows('Clientes').filter(row => [row.first_name, row.last_name, row.phone].some(value => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(query)));
      return this.page(rows.map(row => ({ id: row.id, first_name: row.first_name, last_name: row.last_name, phone: row.phone })), data);
    }
    if (action === 'repairs.get' || action === 'repairs.cancellation' || action === 'diagnoses.list' || action === 'images.list') {
      fields(data, ['id']);
      const repair = this.repair(user, data.id);
      if (action === 'repairs.cancellation') return { repair_id: repair.id, pending: this.cancellation(repair) };
      if (action === 'images.list') return this.images(repair);
      return action === 'repairs.get' ? this.repairView(repair) : this.rows('Diagnósticos').filter(row => row.repair_id === repair.id);
    }
    fields(data, ['offset', 'limit']);
    if (action === 'repairs.list') {
      const page = this.page(this.rows('Reparaciones').filter(row => this.visible(user, row)), data);
      return { ...page, items: page.items.map(row => this.repairView(row)) };
    }
    if (action === 'dashboard.get') {
      const rows = this.rows('Reparaciones').filter(row => this.visible(user, row));
      return { total: rows.length, by_status: Object.fromEntries(statuses.map(status => [status, rows.filter(row => row.status === status).length])) };
    }
    if (action === 'activity.list') {
      const rows = this.rows('Actividad').filter(row => user.role === 'admin' || Boolean(row.repair_id && this.find('Reparaciones', String(row.repair_id)) && this.visible(user, this.find('Reparaciones', String(row.repair_id))!)));
      // Una fila corrupta se omite con advertencia. Nunca se incluyen respuestas
      // almacenadas de otras entidades ni huellas de contraseñas.
      const items: Row[] = [];
      for (const row of rows) {
        const state = this.state(row);
        if (!state) { this.warn('ACTIVITY_ROW_SKIPPED', row); continue; }
        // Solo movimientos confirmados: una fila prepared o abandoned no es un hecho
        // consumado. Las lecturas no toman lock y pueden ver una escritura en curso.
        if (state.phase !== 'committed') continue;
        const audit = state.audit;
        if (!audit || typeof audit !== 'object' || Array.isArray(audit)) { this.warn('ACTIVITY_ROW_SKIPPED', row); continue; }
        items.push({ id: row.id, actor_id: row.actor_id, action: row.action, entity: row.entity, entity_id: row.entity_id, repair_id: row.repair_id, created_at: row.created_at, changes: JSON.stringify(audit) });
      }
      return this.page(items, data);
    }
    this.admin(user);
    if (action === 'clients.list') return this.page(this.rows('Clientes'), data);
    if (action === 'users.list') return this.page(this.rows('Usuarios').map(publicUser), data);
    if (action === 'technicians.list') return this.page(this.rows('Técnicos'), data);
    if (action === 'settings.list') return this.page(this.rows('Configuración').filter(row => !String(row.key).startsWith('security:')), data);
    throw new Fault('FORBIDDEN');
  }
  private write(user: Row, action: string, data: Record<string, unknown>, request: { id: string; fingerprint: string }): unknown {
    let table: Table = 'Clientes';
    let before: Row | undefined;
    let after: Row;
    let repairId = '';
    let remove = false;
    let result: unknown;
    // Datos de la foto que se añaden al audit de `images.delete`: id de la subida y url.
    let imageReference: { image_id: string; image_url: string } | undefined;
    const id = this.store.id();
    if (action.startsWith('clients.')) {
      table = 'Clientes';
      if (action === 'clients.create') {
        fields(data, ['first_name', 'last_name', 'phone', 'email']);
        after = { id, first_name: text(data.first_name, 100), last_name: text(data.last_name, 100), phone: text(data.phone, 40), email: data.email ? email(data.email) : '', created_at: this.stamp(), version: 1 };
        this.uniqueClient(undefined, String(after.phone), String(after.email));
      } else {
        this.admin(user);
        before = this.find(table, asId(data.id)); ensure(before, 'NOT_FOUND'); this.version(before, data);
        if (action === 'clients.delete') {
          fields(data, ['id', 'version']);
          ensure(!this.rows('Reparaciones').some(row => row.client_id === before!.id), 'RELATED_RECORDS');
          after = before; remove = true;
        } else {
          fields(data, ['id', 'version', 'first_name', 'last_name', 'phone', 'email']);
          after = { ...before, first_name: text(data.first_name, 100), last_name: text(data.last_name, 100), phone: text(data.phone, 40), email: data.email ? email(data.email) : '', version: Number(before.version) + 1 };
          this.uniqueClient(before, String(after.phone), String(after.email));
        }
      }
    } else if (action.startsWith('repairs.')) {
      table = 'Reparaciones';
      if (action === 'repairs.create') {
        fields(data, user.role === 'admin' ? ['client_id', 'device_type', 'device', 'reported_issue', 'estimated_cost', 'final_cost', 'technician_id'] : ['client_id', 'device_type', 'device', 'reported_issue', 'estimated_cost']);
        // El id canónico del cliente se guarda tal como vive en la hoja: un valor con
        // espacios no debe crear una relación que luego falle al comparar por id.
        const client = this.find('Clientes', asId(data.client_id)); ensure(client, 'NOT_FOUND');
        ensure(devices.includes(String(data.device_type)));
        const technician = user.role === 'admin' ? (data.technician_id ? this.find('Técnicos', asId(data.technician_id)) : undefined) : this.technician(user);
        if (data.technician_id || user.role === 'technician') ensure(technician, 'INVALID_ASSIGNMENT');
        if (technician) this.validTechnician(technician);
        after = { id, client_id: String(client.id), device_type: String(data.device_type), device: text(data.device, 200), reported_issue: text(data.reported_issue, 5000), status: 'received', technician_id: technician?.id || '', estimated_cost: money(data.estimated_cost), final_cost: user.role === 'admin' ? money(data.final_cost) : '', created_at: this.stamp(), updated_at: this.stamp(), version: 1 };
      } else {
        before = this.repair(user, data.id); this.version(before, data);
        const cancelling = action === 'repairs.cancel_request' || action === 'repairs.cancel_approve' || action === 'repairs.cancel_reject';
        if (cancelling) {
          fields(data, ['id', 'version']);
          ensure(!this.closed(before), 'INVALID_STATUS');
          const pending = this.cancellation(before);
          if (action === 'repairs.cancel_request') {
            // Solo el técnico asignado solicita; el administrador cancela directamente.
            ensure(user.role === 'technician', 'FORBIDDEN');
            ensure(!pending, 'ALREADY_REQUESTED');
            after = before;
          } else {
            this.admin(user);
            ensure(pending, 'NO_PENDING_REQUEST');
            // Aprobar es la cancelación efectiva; rechazar solo resuelve la solicitud.
            after = action === 'repairs.cancel_approve'
              ? { ...before, status: 'cancelled', updated_at: this.stamp(), version: Number(before.version) + 1 }
              : before;
          }
        } else {
          after = { ...before, updated_at: this.stamp(), version: Number(before.version) + 1 };
          if (action === 'repairs.update') {
            fields(data, user.role === 'admin' ? ['id', 'version', 'estimated_cost', 'final_cost', 'device', 'reported_issue'] : ['id', 'version', 'estimated_cost']);
            if ('estimated_cost' in data) after.estimated_cost = money(data.estimated_cost);
            if ('final_cost' in data) after.final_cost = money(data.final_cost);
            if ('device' in data) after.device = text(data.device, 200);
            if ('reported_issue' in data) after.reported_issue = text(data.reported_issue, 5000);
          } else if (action === 'repairs.assign') {
            this.admin(user); fields(data, ['id', 'version', 'technician_id']);
            const technician = this.find('Técnicos', asId(data.technician_id)); ensure(technician, 'NOT_FOUND'); this.validTechnician(technician);
            after.technician_id = technician.id;
          } else if (action === 'repairs.status') {
            fields(data, ['id', 'version', 'status']);
            ensure(statuses.includes(String(data.status)));
            if (user.role !== 'admin') {
              const next: Record<string, string> = { received: 'diagnosing', diagnosing: 'awaiting_approval', awaiting_approval: 'repairing', repairing: 'ready' };
              ensure(next[String(before.status)] === data.status, 'FORBIDDEN');
            }
            after.status = String(data.status);
          } else {
            this.admin(user); fields(data, ['id', 'version']);
            ensure(!this.rows('Diagnósticos').some(row => row.repair_id === before!.id), 'RELATED_RECORDS');
            remove = true;
          }
        }
      }
      repairId = String(after.id);
    } else if (action === 'diagnoses.create') {
      fields(data, ['repair_id', 'description']);
      const repair = this.repair(user, data.repair_id); repairId = String(repair.id); table = 'Diagnósticos';
      after = { id, repair_id: repair.id, author_id: user.id, description: text(data.description, 10000), created_at: this.stamp() };
    } else if (action.startsWith('users.')) {
      this.admin(user); table = 'Usuarios';
      if (action === 'users.create') {
        fields(data, ['email', 'password', 'role']);
        const address = email(data.email); ensure(!this.rows(table).some(row => row.email === address), 'ALREADY_EXISTS');
        ensure(['admin', 'technician'].includes(String(data.role)));
        const salt = this.store.id() + this.store.id();
        after = { id, email: address, role: String(data.role), active: true, password_hash: this.store.password(password(data.password), salt), password_salt: salt, password_algorithm: KDF, password_parameters: PARAMETERS, created_at: this.stamp(), version: 1 };
      } else {
        before = this.find(table, asId(data.id)); ensure(before, 'NOT_FOUND'); this.version(before, data);
        after = { ...before, version: Number(before.version) + 1 };
        if (action === 'users.password') {
          fields(data, ['id', 'version', 'password']);
          const salt = this.store.id() + this.store.id();
          Object.assign(after, { password_hash: this.store.password(password(data.password), salt), password_salt: salt, password_algorithm: KDF, password_parameters: PARAMETERS });
        } else {
          fields(data, ['id', 'version', 'active']); ensure(typeof data.active === 'boolean');
          ensure(before.id !== user.id || data.active, 'LAST_ADMIN'); after.active = data.active;
        }
      }
      result = publicUser(after);
    } else if (action.startsWith('technicians.')) {
      this.admin(user); table = 'Técnicos';
      if (action === 'technicians.create') {
        fields(data, ['user_id', 'display_name']);
        const account = this.find('Usuarios', asId(data.user_id)); ensure(account && active(account) && account.role === 'technician', 'INVALID_ASSIGNMENT');
        ensure(!this.rows(table).some(row => row.user_id === account.id), 'ALREADY_EXISTS');
        after = { id, user_id: account.id, display_name: text(data.display_name, 150), available: true, created_at: this.stamp(), version: 1 };
      } else {
        fields(data, ['id', 'version', 'display_name', 'available']);
        before = this.find(table, asId(data.id)); ensure(before, 'NOT_FOUND'); this.version(before, data);
        ensure(typeof data.available === 'boolean');
        after = { ...before, display_name: text(data.display_name, 150), available: data.available, version: Number(before.version) + 1 };
      }
    } else if (action === 'settings.set') {
      this.admin(user); fields(data, ['key', 'value', 'version']); table = 'Configuración';
      const key = text(data.key, 80); ensure(!key.startsWith('security:'), 'FORBIDDEN');
      // No permitir configurar claves ni ampliar permisos/transiciones desde un navegador.
      ensure(['business_name', 'business_phone', 'business_address'].includes(key), 'FORBIDDEN');
      before = this.setting(key);
      if (before) this.version(before, data); else ensure(data.version === 0, 'CONFLICT');
      after = { key, value: text(data.value, 500), version: Number(before?.version || 0) + 1 };
    } else if (action === 'images.upload') {
      fields(data, ['repair_id', 'version', 'image']);
      before = this.repair(user, data.repair_id); this.version(before, data);
      ensure(typeof data.image === 'string' && data.image.length > 0 && data.image.length <= 2800000, 'INVALID_IMAGE');
      table = 'Reparaciones'; repairId = String(before.id);
      after = { ...before, updated_at: this.stamp(), version: Number(before.version) + 1 };
      // Subir antes de registrar la intención: una subida fallida (imagen inválida, clave
      // ausente o proveedor caído) no debe dejar una fila `prepared` que bloquee todas las
      // escrituras hasta el vencimiento del plazo.
      const url = this.store.upload(data.image);
      result = { url, repair_id: before.id, version: after.version };
      // La intención se registra solo con una URL real: si la escritura posterior falla,
      // la URL huérfana queda en el ledger para recuperación manual, nunca silenciosa.
      const intent: Row = { id: request.id, actor_id: user.id, action, entity: table, entity_id: before.id, repair_id: repairId, created_at: this.stamp(), changes: JSON.stringify({ phase: 'prepared', fingerprint: request.fingerprint, audit: { repair_id: before.id, image_url: url } }) };
      this.put('Actividad', intent);
      this.put(table, after);
      this.put('Actividad', { ...intent, changes: JSON.stringify({ phase: 'committed', fingerprint: request.fingerprint, audit: { image_url: url }, result }) });
      return result;
    } else if (action === 'images.delete') {
      fields(data, ['repair_id', 'image_id', 'version']);
      before = this.repair(user, data.repair_id); this.version(before, data);
      // `image_id` es la fila de Actividad de la subida: id de usuario + ':' + request_id.
      const photo = this.find('Actividad', text(data.image_id, 200));
      const state = photo && photo.action === 'images.upload' && photo.repair_id === before.id ? this.state(photo) : null;
      const image = state && state.phase === 'committed' && state.result && typeof state.result === 'object' && !Array.isArray(state.result) ? state.result as Record<string, unknown> : null;
      ensure(photo && image && typeof image.url === 'string', 'NOT_FOUND');
      // La baja no elimina filas: una foto ya borrada deja de existir por su entrada committed.
      const deleted = this.rows('Actividad').some(row => {
        if (row.action !== 'images.delete' || row.repair_id !== before!.id) return false;
        const entry = this.state(row), audit = entry?.audit;
        return entry?.phase === 'committed' && Boolean(audit && typeof audit === 'object' && !Array.isArray(audit) && (audit as Record<string, unknown>).image_id === photo.id);
      });
      ensure(!deleted, 'NOT_FOUND');
      table = 'Reparaciones'; repairId = String(before.id);
      after = { ...before, updated_at: this.stamp(), version: Number(before.version) + 1 };
      imageReference = { image_id: String(photo.id), image_url: String(image.url) };
    } else {
      throw new Fault('FORBIDDEN');
    }
    result ??= remove ? { deleted: true } : after;
    const sanitize = (row: Row | undefined) => row ? Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('password_') && key !== 'token_hash')) : null;
    // No guardar huellas de payloads con contraseñas: permiten ataques offline sobre el registro.
    const fingerprint = action === 'users.create' || action === 'users.password' ? '' : request.fingerprint;
    const audit = { before: sanitize(before), after: remove ? null : sanitize(after), ...(imageReference ?? {}) };
    const activity: Row = { id: request.id, actor_id: user.id, action, entity: table, entity_id: after.id || after.key, repair_id: repairId, created_at: this.stamp(), changes: JSON.stringify({ phase: 'prepared', fingerprint, audit }) };
    this.put('Actividad', activity);
    if (remove) this.remove(table, String(after.id)); else this.put(table, after);
    if (action === 'users.password' || (action === 'users.update' && after.active === false)) {
      for (const session of this.rows('Sessions').filter(row => row.user_id === after.id && !row.revoked_at)) this.put('Sessions', { ...session, revoked_at: this.stamp() });
    }
    this.put('Actividad', { ...activity, changes: JSON.stringify({ phase: 'committed', fingerprint, audit, result }) });
    // The ledger keeps the canonical row; derived names are added only to the response.
    return action.startsWith('repairs.') || action === 'images.delete' ? this.repairView(result as Row) : result;
  }
  private validTechnician(technician: Row) {
    const account = this.find('Usuarios', String(technician.user_id));
    ensure(account && active(account) && account.role === 'technician' && (technician.available === true || technician.available === 'true'), 'INVALID_ASSIGNMENT');
  }
}
