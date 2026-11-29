/** Metadata sidecar naming for database backups. */

export function dbMetaPath(databasePath: string): string {
  return databasePath + '.meta.json';
}
