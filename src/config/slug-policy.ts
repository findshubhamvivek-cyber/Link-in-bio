export interface SlugBounds {
  minLength: number;
  maxLength: number;
}

export function getSlugBoundsFromProcessEnv(): SlugBounds {
  const minRaw = Number(process.env.SLUG_MIN_LENGTH ?? 3);
  const maxRaw = Number(process.env.SLUG_MAX_LENGTH ?? 40);
  const minLength = Number.isInteger(minRaw) && minRaw >= 2 ? minRaw : 3;
  const maxLength = Number.isInteger(maxRaw) && maxRaw >= minLength ? maxRaw : 40;
  return { minLength, maxLength };
}

export function buildAsciiSlugRegex(bounds: SlugBounds = getSlugBoundsFromProcessEnv()): RegExp {
  const innerMin = Math.max(0, bounds.minLength - 2);
  const innerMax = Math.max(innerMin, bounds.maxLength - 2);
  return new RegExp(`^[a-z0-9](?:[a-z0-9_-]{${innerMin},${innerMax}}[a-z0-9])$`);
}

export function buildPathnameSlugRegex(
  bounds: SlugBounds = getSlugBoundsFromProcessEnv()
): RegExp {
  const innerMin = Math.max(0, bounds.minLength - 2);
  const innerMax = Math.max(innerMin, bounds.maxLength - 2);
  return new RegExp(`^\\/([a-zA-Z0-9][a-zA-Z0-9_-]{${innerMin},${innerMax}}[a-zA-Z0-9])$`);
}
