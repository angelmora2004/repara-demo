import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Self-contained on purpose: the root test script runs workspace-model.test.mjs,
// which imports this suite. The model has only type imports, so a data URL is enough.
function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const source = await readFile(new URL("../src/features/workspace/settings-model.ts", import.meta.url), "utf8");
const model = await import(`data:text/javascript;base64,${Buffer.from(transpile(source)).toString("base64")}`);
const {
  editableSettingKeys, settingValueMaxLength, canManageSettings, isEditableSettingKey,
  isProtectedSettingKey, settingDefinition, settingLabel, settingAccessLabel, mapSettingRecord,
  mapSettingPage, sortSettings, missingEditableKeys, validateSettingDraft, buildSettingPayload,
} = model;

const rawSetting = { key: "business_name", value: "REPARA", version: 2 };

test("mapSettingRecord normaliza una fila completa de settings.list", () => {
  assert.deepEqual(mapSettingRecord(rawSetting), { key: "business_name", value: "REPARA", version: 2 });
  assert.equal(mapSettingRecord({ ...rawSetting, key: "  business_name  " }).key, "business_name");
  assert.equal(mapSettingRecord({ ...rawSetting, version: "2" }).version, 2);
  assert.equal(mapSettingRecord({ ...rawSetting, value: 123 }).value, "123");
  assert.equal(mapSettingRecord({ ...rawSetting, value: true }).value, "true");
  assert.equal(mapSettingRecord({ ...rawSetting, value: "" }).value, "");
});
test("mapSettingRecord descarta filas sin clave, versión o valor, y claves protegidas", () => {
  for (const raw of [
    null, [], "texto", {},
    { ...rawSetting, key: "" },
    { ...rawSetting, key: "   " },
    { ...rawSetting, version: undefined },
    { ...rawSetting, version: -1 },
    { ...rawSetting, version: 1.5 },
    { ...rawSetting, value: undefined },
    { ...rawSetting, value: null },
    { ...rawSetting, value: { nested: true } },
    { ...rawSetting, key: "security:login:global" },
  ]) assert.equal(mapSettingRecord(raw), null, JSON.stringify(raw));
});
test("mapSettingPage cuenta filas ilegibles y acepta next_offset solo cuando es válido", () => {
  const page = mapSettingPage({ items: [rawSetting, { key: "roto" }, { ...rawSetting, key: "business_phone" }], next_offset: 100 });
  assert.equal(page.items.length, 2);
  assert.equal(page.skipped, 1);
  assert.equal(page.nextOffset, 100);
  assert.equal(mapSettingPage({ items: [], next_offset: null }).nextOffset, null);
  assert.equal(mapSettingPage({ items: [], next_offset: "100" }).nextOffset, null);
  for (const raw of [null, [], {}, { items: "no" }]) assert.equal(mapSettingPage(raw), null);
});
test("solo el administrador puede gestionar la configuración desde la interfaz", () => {
  assert.equal(canManageSettings("admin"), true);
  assert.equal(canManageSettings("technician"), false);
  assert.equal(canManageSettings(null), false);
});
test("solo las claves que el backend acepta son editables", () => {
  assert.deepEqual([...editableSettingKeys], ["business_name", "business_phone", "business_address"]);
  for (const key of editableSettingKeys) {
    assert.equal(isEditableSettingKey(key), true, key);
    assert.equal(settingAccessLabel(key), "Editable", key);
    assert.equal(settingDefinition(key)?.key, key);
    assert.ok(settingDefinition(key).label.length > 0);
  }
  for (const key of ["security:login:global", "transition_matrix", "otra_clave"]) {
    assert.equal(isEditableSettingKey(key), false, key);
    assert.equal(settingAccessLabel(key), "Solo lectura", key);
    // Unknown keys keep their verbatim name and get no invented description.
    assert.equal(settingDefinition(key), null, key);
    assert.equal(settingLabel(key), key);
  }
  assert.equal(isProtectedSettingKey("security:login:global"), true);
  assert.equal(isProtectedSettingKey("business_name"), false);
});
test("sortSettings deja primero los parámetros conocidos y luego el resto por clave", () => {
  const items = [
    { key: "zeta", value: "1", version: 1 },
    { key: "business_address", value: "Calle", version: 1 },
    { key: "alpha", value: "2", version: 1 },
    { key: "business_name", value: "REPARA", version: 1 },
  ];
  assert.deepEqual(sortSettings(items).map((item) => item.key), ["business_name", "business_address", "alpha", "zeta"]);
  assert.deepEqual(items.map((item) => item.key), ["zeta", "business_address", "alpha", "business_name"]);
});
test("missingEditableKeys solo propone claves que el servidor permite crear", () => {
  assert.deepEqual(missingEditableKeys([]), ["business_name", "business_phone", "business_address"]);
  assert.deepEqual(missingEditableKeys([{ key: "business_phone", value: "0", version: 1 }]), ["business_name", "business_address"]);
  assert.deepEqual(missingEditableKeys(editableSettingKeys.map((key) => ({ key, value: "x", version: 1 }))), []);
});
test("validateSettingDraft rechaza claves no editables y valores vacíos o fuera de límite", () => {
  assert.deepEqual(validateSettingDraft({ key: "business_name", value: "REPARA" }), {});
  assert.equal(validateSettingDraft({ key: "transition_matrix", value: "x" }).key !== undefined, true);
  assert.equal(validateSettingDraft({ key: "", value: "x" }).key !== undefined, true);
  assert.equal(validateSettingDraft({ key: "business_name", value: "   " }).value !== undefined, true);
  assert.equal(validateSettingDraft({ key: "business_name", value: "x".repeat(settingValueMaxLength + 1) }).value !== undefined, true);
  assert.deepEqual(validateSettingDraft({ key: "business_name", value: "x".repeat(settingValueMaxLength) }), {});
  assert.equal(validateSettingDraft({ key: "business_name", value: "hola\u0001mundo" }).value !== undefined, true);
  assert.deepEqual(validateSettingDraft({ key: "business_address", value: "Línea con acentos y ñ" }), {});
});
test("buildSettingPayload recorta el valor y usa la versión vigente", () => {
  assert.deepEqual(buildSettingPayload("business_name", "  REPARA  ", null), { key: "business_name", value: "REPARA", version: 0 });
  assert.deepEqual(buildSettingPayload("business_name", "REPARA", { key: "business_name", value: "Viejo", version: 4 }), { key: "business_name", value: "REPARA", version: 4 });
});
