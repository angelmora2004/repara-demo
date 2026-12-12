/** Ejecutar solo desde el editor. No publica endpoints ni implementa autenticación. */
const REPARA_SCHEMA_: Readonly<Record<string, readonly string[]>> = {
  Usuarios: ["id", "email", "role", "active", "password_hash", "password_salt", "password_algorithm", "password_parameters", "created_at", "version"],
  "Técnicos": ["id", "user_id", "display_name", "available", "created_at", "version"],
  Clientes: ["id", "first_name", "last_name", "phone", "email", "created_at", "version"],
  Reparaciones: ["id", "client_id", "device_type", "device", "reported_issue", "status", "technician_id", "estimated_cost", "final_cost", "created_at", "updated_at", "version"],
  "Diagnósticos": ["id", "repair_id", "author_id", "description", "created_at"],
  Actividad: ["id", "actor_id", "action", "entity", "entity_id", "repair_id", "created_at", "changes"],
  "Configuración": ["key", "value", "version"],
  Sessions: ["id", "user_id", "token_hash", "created_at", "expires_at", "revoked_at"],
};

function reparaDatabase_() {
  const id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("CONFIGURATION_REQUIRED");
  // No se permite que el acceso directo a Sheets eluda los futuros permisos de negocio.
  const file = DriveApp.getFileById(id);
  if (file.getSharingAccess() !== DriveApp.Access.PRIVATE) throw new Error("RESTRICT_SHEET_ACCESS");
  const owner = file.getOwner();
  const actor = Session.getActiveUser().getEmail();
  if (!actor || !owner || actor !== owner.getEmail()) throw new Error("OWNER_REQUIRED");
  return SpreadsheetApp.openById(id);
}

function reparaValidateHeaders_(sheet: ReparaSheet, expected: readonly string[]): void {
  if (sheet.getLastRow() === 0) return;
  if (sheet.getLastColumn() !== expected.length) throw new Error("SCHEMA_MISMATCH");
  const actual = sheet.getRange(1, 1, 1, expected.length).getValues()[0];
  if (expected.some((name, index) => actual[index] !== name)) throw new Error("SCHEMA_MISMATCH");
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Entrada ejecutada desde el editor de Apps Script.
function initializeRepara(): void {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error("BUSY_RETRY");
  try {
    const database = reparaDatabase_();
    const sheets = database.getSheets();
    const existing = new Map(sheets.map(sheet => [sheet.getName(), sheet]));
    const names = Object.keys(REPARA_SCHEMA_);
    // Reutilizar únicamente la pestaña inicial vacía: no borrar hojas ni datos.
    const initial = sheets.length === 1 && sheets[0].getLastRow() === 0
      && /^(hoja\s?1|sheet\s?1)$/i.test(sheets[0].getName()) ? sheets[0] : null;
    if (sheets.some(sheet => !names.includes(sheet.getName()) && sheet !== initial)) {
      throw new Error("UNEXPECTED_SHEETS_REVIEW_REQUIRED");
    }
    // Prevalidar todas las hojas antes de la primera escritura.
    for (const name of names) {
      const sheet = existing.get(name);
      if (sheet) reparaValidateHeaders_(sheet, REPARA_SCHEMA_[name]);
    }
    if (initial) {
      initial.setName("Usuarios");
      existing.set("Usuarios", initial);
    }
    for (const name of names) {
      const sheet = existing.get(name) ?? database.insertSheet(name);
      if (sheet.getLastRow() === 0) {
        sheet.getRange(1, 1, 1, REPARA_SCHEMA_[name].length).setValues([[...REPARA_SCHEMA_[name]]]);
      }
      sheet.setFrozenRows(1);
    }
    SpreadsheetApp.flush();
    console.log("REPARA_SCHEMA_READY");
  } catch (error) {
    reparaSafeFailure_(error);
  } finally {
    lock.releaseLock();
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Entrada ejecutada desde el editor de Apps Script.
function verifyRepara(): void {
  try {
    const database = reparaDatabase_();
    const sheets = database.getSheets();
    const names = Object.keys(REPARA_SCHEMA_);
    if (sheets.length !== names.length) throw new Error("SCHEMA_NOT_READY");
    for (const name of names) {
      const sheet = sheets.find(candidate => candidate.getName() === name);
      if (!sheet || sheet.getLastRow() === 0) throw new Error("SCHEMA_NOT_READY");
      reparaValidateHeaders_(sheet, REPARA_SCHEMA_[name]);
    }
    // Solo presencia, nunca valores de propiedades ni registros de las hojas.
    console.log(JSON.stringify({
      schema_ready: true,
      imgbb_configured: Boolean(PropertiesService.getScriptProperties().getProperty("IMGBB_API_KEY")),
      authentication_ready: false,
      api_ready: false,
    }));
  } catch (error) {
    reparaSafeFailure_(error);
  }
}

function reparaSafeFailure_(error: unknown): never {
  const codes = ["CONFIGURATION_REQUIRED", "RESTRICT_SHEET_ACCESS", "OWNER_REQUIRED", "SCHEMA_MISMATCH", "SCHEMA_NOT_READY", "UNEXPECTED_SHEETS_REVIEW_REQUIRED"];
  const code = error instanceof Error && codes.includes(error.message) ? error.message : "SERVICE_UNAVAILABLE";
  // Nunca propagar excepciones de Google que pudieran incluir identificadores o datos.
  throw new Error(code);
}
