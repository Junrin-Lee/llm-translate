/**
 * Whether a subtitle track is already in the user's target language, so there is
 * nothing to translate and the toggle should stay hidden (ADR-0008). Region and
 * script subtags are ignored except for Chinese, where Simplified and
 * Traditional are different targets.
 */
export function sameLanguage(track: string | null | undefined, target: string): boolean {
  if (!track) return false;
  const a = normalize(track);
  const b = normalize(target);
  if (a.primary !== b.primary) return false;
  if (a.primary !== 'zh') return true;
  return a.script === b.script;
}

interface Tag {
  primary: string;
  /** For zh only: 'hans' or 'hant'; everything else is left undefined. */
  script?: string;
}

const HANT_REGIONS = new Set(['tw', 'hk', 'mo']);

function normalize(tag: string): Tag {
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-').filter(Boolean);
  const primary = parts[0] ?? '';
  if (primary !== 'zh') return { primary };
  const rest = parts.slice(1);
  if (rest.includes('hant') || rest.some((p) => HANT_REGIONS.has(p))) {
    return { primary, script: 'hant' };
  }
  return { primary, script: 'hans' };
}
