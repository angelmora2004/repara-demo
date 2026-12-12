// Subconjunto de servicios usado por el inicializador; sin dependencias de navegador.
interface ReparaRange {
  getValues(): unknown[][];
  setValues(values: string[][]): ReparaRange;
}
interface ReparaSheet {
  getName(): string;
  setName(name: string): ReparaSheet;
  getLastRow(): number;
  getLastColumn(): number;
  getRange(row: number, column: number, rows: number, columns: number): ReparaRange;
  setFrozenRows(rows: number): void;
}
declare const PropertiesService: {
  getScriptProperties(): { getProperty(name: string): string | null };
};
declare const SpreadsheetApp: {
  openById(id: string): {
    getSheets(): ReparaSheet[];
    insertSheet(name: string): ReparaSheet;
  };
  flush(): void;
};
declare const DriveApp: {
  Access: { PRIVATE: unknown };
  getFileById(id: string): {
    getSharingAccess(): unknown;
    getOwner(): { getEmail(): string } | null;
  };
};
declare const Session: { getActiveUser(): { getEmail(): string } };
declare const LockService: {
  getScriptLock(): { tryLock(ms: number): boolean; releaseLock(): void };
};
declare const console: { log(value: string): void };
