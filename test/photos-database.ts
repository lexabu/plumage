/** The few Photos tables Plumage reads, for tests. */

import type { DatabaseSync } from 'node:sqlite';

export const COPY = 'CCCCCCCC-0000-4000-8000-000000000003';

const SCHEMA = `
  CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID, ZFILENAME, ZDIRECTORY, ZDATECREATED REAL, ZLATITUDE, ZLONGITUDE, ZFAVORITE, ZTRASHEDSTATE, ZADJUSTMENTTIMESTAMP, ZHIDDEN DEFAULT 0);
  CREATE TABLE ZADDITIONALASSETATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET, ZORIGINALFILENAME, ZTITLE);
  CREATE TABLE ZASSETDESCRIPTION (Z_PK INTEGER PRIMARY KEY, ZASSETATTRIBUTES, ZLONGDESCRIPTION);
  CREATE TABLE ZEXTENDEDATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET, ZCAMERAMODEL);
  CREATE TABLE ZKEYWORD (Z_PK INTEGER PRIMARY KEY, ZTITLE UNIQUE);
  CREATE TABLE Z_1KEYWORDS (Z_1ASSETATTRIBUTES, Z_53KEYWORDS);
  CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, ZTITLE UNIQUE, ZKIND, ZTRASHEDSTATE, ZPARENTFOLDER);
  CREATE TABLE Z_34ASSETS (Z_34ALBUMS, Z_3ASSETS);
`;

export function createTables(db: DatabaseSync): void {
  db.exec(SCHEMA);
}

export function addPhoto(
  db: DatabaseSync,
  photo: { uuid: string; file: string; taken: number; caption?: string; keywords?: string[]; albums?: string[]; editedAt?: number },
): void {
  const asset = db
    .prepare('INSERT INTO ZASSET (ZUUID, ZFILENAME, ZDIRECTORY, ZDATECREATED, ZFAVORITE, ZTRASHEDSTATE, ZADJUSTMENTTIMESTAMP) VALUES (?, ?, 0, ?, 0, 0, ?)')
    .run(photo.uuid, photo.file, photo.taken, photo.editedAt ?? null).lastInsertRowid;
  const attributes = db.prepare('INSERT INTO ZADDITIONALASSETATTRIBUTES (ZASSET, ZORIGINALFILENAME) VALUES (?, ?)').run(asset, photo.file).lastInsertRowid;
  if (photo.caption) db.prepare('INSERT INTO ZASSETDESCRIPTION (ZASSETATTRIBUTES, ZLONGDESCRIPTION) VALUES (?, ?)').run(attributes, photo.caption);
  for (const title of photo.keywords ?? []) {
    db.prepare('INSERT OR IGNORE INTO ZKEYWORD (ZTITLE) VALUES (?)').run(title);
    db.prepare('INSERT INTO Z_1KEYWORDS SELECT ?, Z_PK FROM ZKEYWORD WHERE ZTITLE = ?').run(attributes, title);
  }
  for (const title of photo.albums ?? []) {
    db.prepare('INSERT OR IGNORE INTO ZGENERICALBUM (ZTITLE, ZKIND, ZTRASHEDSTATE) VALUES (?, 2, 0)').run(title);
    db.prepare('INSERT INTO Z_34ASSETS SELECT Z_PK, ? FROM ZGENERICALBUM WHERE ZTITLE = ?').run(asset, title);
  }
}
