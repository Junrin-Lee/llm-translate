/**
 * Site adapters for Video Subtitle Translation (ADR-0008).
 *
 * Every site answers the same three questions behind this interface: is there a
 * subtitle track, what language is it in, and either hand over the whole track
 * or let the caller watch cues as the player shows them. The orchestrator and
 * the overlay never learn which site they are on.
 */

/** One subtitle cue. Times are seconds from the start of the media. */
export interface SubtitleCue {
  start: number;
  end: number;
  /** Plain text; markup from the source format is already stripped. */
  text: string;
}

export interface TrackInfo {
  /** BCP-47 tag as the site reports it, or null when the site does not say. */
  lang: string | null;
  /** Human label the site attaches to the track, when any. */
  label?: string;
  /**
   * True when `loadTrack()` can return every cue up front (the pre-fetch path).
   * False means only `observeCues()` works (the degraded, cue-by-cue path).
   */
  complete: boolean;
}

/**
 * Degraded-path callback, given every cue the player shows each time that set
 * changes (cues can overlap). An empty list means it cleared its caption area,
 * so the overlay should show nothing until the next.
 */
export type CueListener = (shown: SubtitleCue[]) => void;

export interface SiteAdapter {
  readonly id: 'track' | 'youtube' | 'bilibili';
  /** The media element the overlay anchors to and reads the playhead from. */
  readonly video: HTMLVideoElement;
  /** Null when the page has no usable subtitle track right now. */
  detect(): Promise<TrackInfo | null>;
  /**
   * Every cue in playback order. Rejects when `detect()` said `complete: false`.
   * Aborting `signal` means the caller no longer wants the track: whatever the
   * adapter still has scheduled for it (timers, clicks on the player) is
   * cancelled and the promise rejects.
   */
  loadTrack(signal?: AbortSignal): Promise<SubtitleCue[]>;
  /**
   * Degraded path: call `listener` with the cues showing each time they change.
   * Returns a disposer. Used when the whole track cannot be obtained.
   */
  observeCues(listener: CueListener): () => void;
  /**
   * Hide the player's own rendering of the track while the overlay shows the
   * cues itself, and put it back afterwards. Sites that render captions in
   * their own DOM may leave this out.
   */
  suppressNative?(on: boolean): void;
}

export interface AdapterFactory {
  readonly id: SiteAdapter['id'];
  /** Whether this factory handles the given page at all. */
  matches(location: Pick<Location, 'hostname'>): boolean;
  /** An adapter for the given video, or null when this video has nothing to offer. */
  create(video: HTMLVideoElement): SiteAdapter | null;
}

/**
 * Pick the video an adapter should attach to: the largest one on screen. A page
 * with several players (previews, ads) almost always means the big one.
 */
export function pickVideo(doc: Document): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (const video of Array.from(doc.querySelectorAll('video'))) {
    const rect = video.getBoundingClientRect();
    const area = rect.width * rect.height;
    // The first video wins ties, so a page whose players have no layout yet
    // (or a test DOM without one) still yields something.
    if (best === null || area > bestArea) {
      best = video;
      bestArea = area;
    }
  }
  return best;
}

/**
 * Resolve the adapter for this page. Site-specific factories are tried in order
 * so YouTube and bilibili win over the generic one on their own domains; the
 * generic `<track>` factory matches everywhere and comes last.
 */
export function findAdapter(
  factories: readonly AdapterFactory[],
  doc: Document,
  location: Pick<Location, 'hostname'>,
): SiteAdapter | null {
  const video = pickVideo(doc);
  if (!video) return null;
  for (const factory of factories) {
    if (!factory.matches(location)) continue;
    const adapter = factory.create(video);
    if (adapter) return adapter;
  }
  return null;
}
