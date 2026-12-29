/**
 * eBird API 2.0 client.
 *
 * Only the read endpoints this tool needs. All requests carry the API key in
 * `X-eBirdApiToken`; the taxonomy endpoint happens to serve unauthenticated
 * requests, but it is sent with the key anyway rather than relying on that.
 *
 * Free key: https://ebird.org/api/keygen
 */

const BASE_URL = 'https://api.ebird.org/v2';

/** One species entry on a checklist. */
export interface ChecklistObservation {
  speciesCode: string;
  /** Reported count; eBird uses "X" for "present, not counted". */
  howManyStr?: string;
}

export interface Checklist {
  subId: string;
  locId: string;
  /** Local start time at the location, "YYYY-MM-DD HH:mm". */
  obsDt: string;
  /** Duration in hours, absent for incidental observations. */
  durationHrs?: number;
  userDisplayName?: string;
  numObservers?: number;
  /** Where the list came from; Merlin's saved birds are "EBIRD_MERLIN". */
  projId?: string;
  obs: ChecklistObservation[];
}

export interface Hotspot {
  locId: string;
  name: string;
  latitude: number;
  longitude: number;
  countryCode?: string;
  subnational1Code?: string;
}

export interface TaxonomyEntry {
  speciesCode: string;
  comName: string;
  sciName: string;
  /** Official four-letter banding codes. Authoritative — never guess these. */
  bandingCodes?: string[];
  category?: string;
  familyComName?: string;
  order?: string;
}

/** A checklist as listed for a region and date, used to find your own. */
export interface RegionChecklist {
  subId: string;
  userDisplayName?: string;
  locId?: string;
  obsDt?: string;
  numSpecies?: number;
}

export class EbirdError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'EbirdError';
    this.status = status;
  }
}

export class EbirdClient {
  #apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey.trim()) {
      throw new Error(
        'An eBird API key is required. Get a free one at https://ebird.org/api/keygen ' +
          'and set EBIRD_API_KEY.',
      );
    }
    this.#apiKey = apiKey.trim();
  }

  async #get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    const response = await fetch(url, {
      headers: { 'X-eBirdApiToken': this.#apiKey, Accept: 'application/json' },
    });

    if (!response.ok) {
      // 403 is what eBird returns for both a missing and an invalid key, so the
      // message covers both rather than asserting which one it is.
      if (response.status === 403) {
        throw new EbirdError(
          `eBird rejected the request for ${path} (403). Check that EBIRD_API_KEY is ` +
            'set and still valid.',
          403,
        );
      }
      if (response.status === 404) {
        throw new EbirdError(`eBird has no record for ${path} (404).`, 404);
      }
      throw new EbirdError(
        `eBird request failed for ${path}: ${response.status} ${response.statusText}`,
        response.status,
      );
    }

    return (await response.json()) as T;
  }

  /** Full detail for one checklist, by submission id (e.g. "S000000000"). */
  async checklist(subId: string): Promise<Checklist> {
    const normalized = normalizeSubId(subId);
    return this.#get<Checklist>(`/product/checklist/view/${normalized}`);
  }

  /** Hotspot detail, including authoritative coordinates. */
  async hotspot(locId: string): Promise<Hotspot> {
    const raw = await this.#get<Record<string, unknown>>(`/ref/hotspot/info/${locId}`);
    return {
      locId: String(raw['locId'] ?? locId),
      name: String(raw['name'] ?? locId),
      latitude: Number(raw['lat']),
      longitude: Number(raw['lng']),
      ...(raw['countryCode'] ? { countryCode: String(raw['countryCode']) } : {}),
      ...(raw['subnational1Code']
        ? { subnational1Code: String(raw['subnational1Code']) }
        : {}),
    };
  }

  /**
   * Taxonomy for specific species codes, or the full taxonomy when none are
   * given. The full set is large, so callers should cache it.
   */
  async taxonomy(speciesCodes?: string[]): Promise<TaxonomyEntry[]> {
    const params: Record<string, string> = { fmt: 'json' };
    if (speciesCodes && speciesCodes.length > 0) {
      params['species'] = speciesCodes.join(',');
    }
    return this.#get<TaxonomyEntry[]>('/ref/taxonomy/ebird', params);
  }

  /**
   * Checklists submitted in a region on a date.
   *
   * eBird exposes no "my checklists" endpoint, so this is how a user's own
   * submission ids are discovered: list the region/date and match on display
   * name. The result is capped, so a busy hotspot may not include yours —
   * treat a miss as "not found", never as "you had no checklist".
   */
  async regionChecklists(
    regionCode: string,
    year: number,
    month: number,
    day: number,
    maxResults = 200,
  ): Promise<RegionChecklist[]> {
    return this.#get<RegionChecklist[]>(
      `/product/lists/${regionCode}/${year}/${month}/${day}`,
      { maxResults: String(maxResults) },
    );
  }
}

/**
 * Accepts a bare submission id or any eBird checklist URL and returns the id.
 *
 * Users copy the URL far more often than the id, so accepting both avoids a
 * pointless failure mode.
 */
export function normalizeSubId(input: string): string {
  const trimmed = input.trim();
  const match = /\b(S\d+)\b/.exec(trimmed);
  if (!match) {
    throw new Error(
      `"${input}" is not an eBird checklist id or URL. ` +
        'Expected something like S000000000 or https://ebird.org/checklist/S000000000',
    );
  }
  return match[1]!;
}
