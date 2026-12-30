/**
 * Read-only access to the Apple Photos SQLite database.
 *
 * The live database is held open by Photos with a write-ahead log, so it is
 * never queried in place. Every read works against a snapshot copied to a temp
 * directory along with its `-wal` and `-shm` sidecars; omitting the sidecars
 * yields a stale database missing recent edits.
 *
 * Apple's Core Data schema uses generated table and column names that shift
 * between Photos versions, so structural details (the album join table, the
 * description relationship) are discovered at runtime rather than hardcoded.
 */

import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Core Data stores timestamps as seconds since 2001-01-01 UTC. */
const APPLE_EPOCH_OFFSET = 978_307_200;

export interface PhotoAsset {
  /** Apple Photos asset UUID — the stable primary key. */
  uuid: string;
  /** Filename inside the originals directory. */
  filename: string;
  /** Subdirectory inside the originals directory. */
  directory: string | null;
  /** Filename as written by the camera, e.g. "DSC02482.JPG". Collides on rollover. */
  originalFilename: string | null;
  /** Local capture time as ISO 8601 without zone conversion. */
  takenAt: string;
  /** Capture time in Photos' own clock, to a fraction of a second. */
  createdAt: number;
  latitude: number | null;
  longitude: number | null;
  /** Description field contents, or null when unset. */
  description: string | null;
  favorite: boolean;
}

export interface PhotoDetails extends PhotoAsset {
  /** When it was last edited in Photos, in Photos' own clock; null when it never was. */
  editedAt: number | null;
  title: string | null;
  hidden: boolean;
  keywords: string[];
  albums: string[];
}

interface AssetRow {
  uuid: string;
  filename: string;
  directory: string | null;
  original_filename: string | null;
  taken_at: string | null;
  created_at: number;
  latitude: number | null;
  longitude: number | null;
  description: string | null;
  favorite: number | null;
}

/** Photos writes 180/-180 as a sentinel for "no location". */
function validCoordinate(lat: number | null, lon: number | null): boolean {
  if (lat === null || lon === null) return false;
  if (lat === 0 && lon === 0) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  return true;
}

function toAsset(row: AssetRow): PhotoAsset {
  const hasGps = validCoordinate(row.latitude, row.longitude);
  return {
    uuid: row.uuid,
    filename: row.filename,
    directory: row.directory,
    originalFilename: row.original_filename,
    takenAt: row.taken_at ?? '',
    createdAt: row.created_at,
    latitude: hasGps ? row.latitude : null,
    longitude: hasGps ? row.longitude : null,
    description: row.description,
    favorite: row.favorite === 1,
  };
}

export class PhotosLibrary {
  #db: DatabaseSync;
  #tempDir: string;

  private constructor(db: DatabaseSync, tempDir: string) {
    this.#db = db;
    this.#tempDir = tempDir;
  }

  /**
   * Snapshots the library database and opens the copy read-only.
   *
   * Requires Full Disk Access for the running terminal — without it the copy
   * fails with EPERM, which is surfaced as an actionable message rather than a
   * raw errno.
   */
  static open(photosDatabase: string): PhotosLibrary {
    if (!existsSync(photosDatabase)) {
      throw new Error(
        `Photos database not found at ${photosDatabase}\n` +
          'Set PLUMAGE_PHOTOS_LIBRARY to your .photoslibrary bundle.',
      );
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'plumage-'));
    const snapshot = join(tempDir, 'Photos.sqlite');

    try {
      copyFileSync(photosDatabase, snapshot);
      // Sidecars carry recent changes; a snapshot without them reads stale.
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${photosDatabase}${suffix}`;
        if (existsSync(sidecar)) copyFileSync(sidecar, `${snapshot}${suffix}`);
      }
    } catch (error) {
      rmSync(tempDir, { recursive: true, force: true });
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') {
        throw new Error(
          'Cannot read the Photos library (permission denied).\n' +
            'Grant Full Disk Access to your terminal in System Settings > ' +
            'Privacy & Security > Full Disk Access, then try again.',
        );
      }
      throw error;
    }

    return new PhotosLibrary(new DatabaseSync(snapshot, { readOnly: true }), tempDir);
  }

  close(): void {
    this.#db.close();
    rmSync(this.#tempDir, { recursive: true, force: true });
  }

  /**
   * The base SELECT shared by every asset query.
   *
   * `ZASSETDESCRIPTION` hangs off `ZADDITIONALASSETATTRIBUTES`, not off
   * `ZASSET` directly, so the description requires a two-hop join.
   */
  #assetSelect(): string {
    return `
      SELECT
        A.ZUUID                        AS uuid,
        A.ZFILENAME                    AS filename,
        A.ZDIRECTORY                   AS directory,
        AA.ZORIGINALFILENAME           AS original_filename,
        datetime(A.ZDATECREATED + ${APPLE_EPOCH_OFFSET}, 'unixepoch', 'localtime') AS taken_at,
        A.ZDATECREATED                 AS created_at,
        A.ZLATITUDE                    AS latitude,
        A.ZLONGITUDE                   AS longitude,
        D.ZLONGDESCRIPTION             AS description,
        A.ZFAVORITE                    AS favorite
      FROM ZASSET A
      LEFT JOIN ZADDITIONALASSETATTRIBUTES AA ON AA.ZASSET = A.Z_PK
      LEFT JOIN ZASSETDESCRIPTION D ON D.ZASSETATTRIBUTES = AA.Z_PK
      LEFT JOIN ZEXTENDEDATTRIBUTES E ON E.ZASSET = A.Z_PK
    `;
  }

  /** Every asset carrying a non-empty description. The rebuild source. */
  described(): PhotoAsset[] {
    const rows = this.#db
      .prepare(
        `${this.#assetSelect()}
         WHERE D.ZLONGDESCRIPTION IS NOT NULL AND trim(D.ZLONGDESCRIPTION) != ''
         ORDER BY A.ZDATECREATED`,
      )
      .all() as unknown as AssetRow[];
    return rows.map(toAsset);
  }

  /**
   * Assets matching a set of criteria.
   *
   * `favorite` plus `cameraModel` reproduces a Photos smart album exactly, and
   * is the right way to target one camera body: filename prefixes are a proxy
   * that breaks whenever two bodies write the same `DSC` prefix, whereas the
   * camera model comes from EXIF and is what the album itself matches on.
   */
  select(criteria: {
    date?: string;
    favorite?: boolean;
    /** Matched as a substring, the way Photos' "includes" condition works. */
    cameraModel?: string;
    filenamePrefixes?: string[];
    undescribedOnly?: boolean;
  }): PhotoAsset[] {
    const conditions = ['A.ZTRASHEDSTATE = 0'];
    const params: (string | number)[] = [];

    if (criteria.date) {
      conditions.push(
        `date(A.ZDATECREATED + ${APPLE_EPOCH_OFFSET}, 'unixepoch', 'localtime') = ?`,
      );
      params.push(criteria.date);
    }
    if (criteria.favorite) conditions.push('A.ZFAVORITE = 1');
    if (criteria.cameraModel) {
      conditions.push('E.ZCAMERAMODEL LIKE ?');
      params.push(`%${criteria.cameraModel}%`);
    }
    if (criteria.undescribedOnly) {
      conditions.push("trim(coalesce(D.ZLONGDESCRIPTION, '')) = ''");
    }

    const rows = this.#db
      .prepare(
        `${this.#assetSelect()}
         WHERE ${conditions.join(' AND ')}
         ORDER BY A.ZDATECREATED`,
      )
      .all(...params) as unknown as AssetRow[];

    const assets = rows.map(toAsset);
    const prefixes = criteria.filenamePrefixes;
    if (!prefixes || prefixes.length === 0) return assets;

    return assets.filter((a) =>
      prefixes.some((p) =>
        (a.originalFilename ?? '').toUpperCase().startsWith(p.toUpperCase()),
      ),
    );
  }

  /** Local dates having at least one matching asset, with counts. */
  datesMatching(criteria: {
    favorite?: boolean;
    cameraModel?: string;
    undescribedOnly?: boolean;
  }): { date: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const asset of this.select(criteria)) {
      const date = asset.takenAt.slice(0, 10);
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
    return [...counts]
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * Locates the album join table, whose name embeds a schema-version-dependent
   * number (Z_33ASSETS, Z_28ASSETS, ...). Returns the table name plus its two
   * column names, since those carry the same number.
   */
  #albumJoin(): { table: string; albumCol: string; assetCol: string } | null {
    const tables = this.#db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type='table' AND name LIKE 'Z\\_%ASSETS' ESCAPE '\\'`,
      )
      .all() as unknown as { name: string }[];

    for (const { name } of tables) {
      const columns = this.#db
        .prepare(`PRAGMA table_info('${name}')`)
        .all() as unknown as { name: string }[];
      const albumCol = columns.find((c) => /ALBUMS$/.test(c.name))?.name;
      const assetCol = columns.find((c) => /ASSETS$/.test(c.name))?.name;
      if (albumCol && assetCol) return { table: name, albumCol, assetCol };
    }
    return null;
  }

  /**
   * Assets in a named album. Photos keeps deleted photos in the album's join
   * table until the trash empties, so they are filtered out here.
   *
   * Smart albums compute their contents at display time and have no join-table
   * rows, so they cannot be read this way; the caller is told to filter
   * explicitly instead of silently receiving an empty list.
   */
  album(title: string): PhotoAsset[] {
    const album = this.#db
      .prepare('SELECT Z_PK, ZKIND FROM ZGENERICALBUM WHERE ZTITLE = ? AND ZTRASHEDSTATE = 0')
      .get(title) as unknown as { Z_PK: number; ZKIND: number } | undefined;

    if (!album) {
      const available = this.albumTitles().slice(0, 20).join(', ');
      throw new Error(`No album titled "${title}". Available: ${available}`);
    }

    const join = this.#albumJoin();
    if (!join) throw new Error('Could not locate the album join table.');

    const rows = this.#db
      .prepare(
        `${this.#assetSelect()}
         JOIN ${join.table} J ON J.${join.assetCol} = A.Z_PK
         WHERE J.${join.albumCol} = ? AND A.ZTRASHEDSTATE = 0
         ORDER BY A.ZDATECREATED`,
      )
      .all(album.Z_PK) as unknown as AssetRow[];

    if (rows.length === 0) {
      throw new Error(
        `Album "${title}" returned no assets. Smart albums are computed at ` +
          'display time and cannot be read from the database; scan the full ' +
          'library with a filter instead.',
      );
    }

    return rows.map(toAsset);
  }

  /** UUIDs in each album directly inside a folder, by album title. */
  albumsInFolder(folder: string): Map<string, Set<string>> {
    const albums = this.#db
      .prepare(
        `SELECT B.Z_PK AS pk, B.ZTITLE AS title FROM ZGENERICALBUM B
         JOIN ZGENERICALBUM F ON F.Z_PK = B.ZPARENTFOLDER
         WHERE F.ZTITLE = ? AND F.ZTRASHEDSTATE = 0 AND B.ZTRASHEDSTATE = 0 AND B.ZTITLE IS NOT NULL`,
      )
      .all(folder) as unknown as { pk: number; title: string }[];

    const join = this.#albumJoin();
    if (!join) throw new Error('Could not locate the album join table.');
    const members = this.#db.prepare(
      `SELECT A.ZUUID AS uuid FROM ${join.table} J JOIN ZASSET A ON A.Z_PK = J.${join.assetCol}
       WHERE J.${join.albumCol} = ? AND A.ZTRASHEDSTATE = 0`,
    );
    return new Map(
      albums.map(({ pk, title }) => [
        title,
        new Set((members.all(pk) as unknown as { uuid: string }[]).map((r) => r.uuid)),
      ]),
    );
  }

  /** The keyword join table. Its name and columns are version-numbered, like the album one. */
  #keywordJoin(): { table: string; keywordCol: string; attributesCol: string } {
    const tables = this.#db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type='table' AND name LIKE 'Z\\_%KEYWORDS' ESCAPE '\\'`,
      )
      .all() as unknown as { name: string }[];

    for (const { name } of tables) {
      const columns = this.#db
        .prepare(`PRAGMA table_info('${name}')`)
        .all() as unknown as { name: string }[];
      const attributesCol = columns.find((c) => /ASSETATTRIBUTES$/.test(c.name))?.name;
      const keywordCol = columns.find((c) => /KEYWORDS$/.test(c.name))?.name;
      if (attributesCol && keywordCol) return { table: name, keywordCol, attributesCol };
    }
    throw new Error('Could not locate the keyword join table.');
  }

  /** Photos with an edit made in Photos itself. */
  editedInPhotos(): Set<string> {
    const rows = this.#db
      .prepare('SELECT ZUUID AS uuid FROM ZASSET WHERE ZADJUSTMENTTIMESTAMP IS NOT NULL AND ZTRASHEDSTATE = 0')
      .all() as unknown as { uuid: string }[];
    return new Set(rows.map((r) => r.uuid));
  }

  /** UUIDs of photos carrying a keyword. */
  withKeyword(keyword: string): Set<string> {
    const join = this.#keywordJoin();
    const rows = this.#db
      .prepare(
        `SELECT A.ZUUID AS uuid FROM ${join.table} J
         JOIN ZKEYWORD K ON K.Z_PK = J.${join.keywordCol}
         JOIN ZADDITIONALASSETATTRIBUTES AA ON AA.Z_PK = J.${join.attributesCol}
         JOIN ZASSET A ON A.Z_PK = AA.ZASSET
         WHERE K.ZTITLE = ? COLLATE NOCASE AND A.ZTRASHEDSTATE = 0`,
      )
      .all(keyword) as unknown as { uuid: string }[];
    return new Set(rows.map((r) => r.uuid));
  }

  /** One photo with its edit time, labels and albums, or null when it is not in the library. */
  details(uuid: string): PhotoDetails | null {
    const row = this.#db
      .prepare(`${this.#assetSelect()} WHERE A.ZUUID = ? AND A.ZTRASHEDSTATE = 0`)
      .get(uuid) as unknown as AssetRow | undefined;
    if (!row) return null;

    const { editedAt, title, hidden } = this.#db
      .prepare(
        `SELECT A.ZADJUSTMENTTIMESTAMP AS editedAt, AA.ZTITLE AS title, A.ZHIDDEN AS hidden
         FROM ZASSET A LEFT JOIN ZADDITIONALASSETATTRIBUTES AA ON AA.ZASSET = A.Z_PK WHERE A.ZUUID = ?`,
      )
      .get(uuid) as unknown as { editedAt: number | null; title: string | null; hidden: number | null };
    const keywords = this.#keywordJoin();
    const albums = this.#albumJoin();
    if (!albums) throw new Error('Could not locate the album join table.');
    const titles = (sql: string) => (this.#db.prepare(sql).all(uuid) as unknown as { title: string }[]).map((r) => r.title);
    return {
      ...toAsset(row),
      editedAt,
      title,
      hidden: hidden === 1,
      keywords: titles(
        `SELECT K.ZTITLE AS title FROM ${keywords.table} J
         JOIN ZKEYWORD K ON K.Z_PK = J.${keywords.keywordCol}
         JOIN ZADDITIONALASSETATTRIBUTES AA ON AA.Z_PK = J.${keywords.attributesCol}
         JOIN ZASSET A ON A.Z_PK = AA.ZASSET WHERE A.ZUUID = ? ORDER BY title`,
      ),
      albums: titles(
        `SELECT B.ZTITLE AS title FROM ${albums.table} J
         JOIN ZGENERICALBUM B ON B.Z_PK = J.${albums.albumCol}
         JOIN ZASSET A ON A.Z_PK = J.${albums.assetCol}
         WHERE A.ZUUID = ? AND B.ZTRASHEDSTATE = 0 AND B.ZTITLE IS NOT NULL ORDER BY title`,
      ),
    };
  }

  albumTitles(): string[] {
    const rows = this.#db
      .prepare(
        `SELECT ZTITLE FROM ZGENERICALBUM
         WHERE ZTITLE IS NOT NULL AND ZTRASHEDSTATE = 0 ORDER BY ZTITLE`,
      )
      .all() as unknown as { ZTITLE: string }[];
    return rows.map((r) => r.ZTITLE);
  }

  /**
   * Assets carrying GPS within a local-date window, excluding a set of
   * filename prefixes. Used to triangulate where a GPS-less camera was, from
   * phone photos taken the same day.
   */
  gpsNear(localDate: string, excludePrefixes: string[]): PhotoAsset[] {
    const rows = this.#db
      .prepare(
        `${this.#assetSelect()}
         WHERE A.ZLATITUDE IS NOT NULL
           AND A.ZLATITUDE BETWEEN -90 AND 90
           AND NOT (A.ZLATITUDE = 0 AND A.ZLONGITUDE = 0)
           AND date(A.ZDATECREATED + ${APPLE_EPOCH_OFFSET}, 'unixepoch', 'localtime') = ?
         ORDER BY A.ZDATECREATED`,
      )
      .all(localDate) as unknown as AssetRow[];

    return rows
      .map(toAsset)
      .filter(
        (a) =>
          !excludePrefixes.some((p) =>
            (a.originalFilename ?? '').toUpperCase().startsWith(p.toUpperCase()),
          ),
      );
  }
}
