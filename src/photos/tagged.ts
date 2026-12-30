import type { Config } from '../config/config.ts';
import { loadDatabase } from '../db/database.ts';
import type { PhotoRecord } from '../db/types.ts';
import { PhotosLibrary } from './library.ts';

/** Tagged photos still in the library, with the library open to read albums and keywords. */
export function withTaggedPhotos<T>(config: Config, use: (library: PhotosLibrary, photos: PhotoRecord[], species: string[]) => T): T {
  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const present = new Set(library.select({}).map((a) => a.uuid));
    const { photos, species } = loadDatabase(config.databasePath);
    return use(library, photos.filter((p) => present.has(p.uuid)), species.map((s) => s.commonName));
  } finally {
    library.close();
  }
}
