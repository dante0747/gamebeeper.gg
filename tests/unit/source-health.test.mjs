/**
 * tests/unit/source-health.test.mjs
 * Unit tests for scripts/lib/source-health.mjs
 */

import { describe, it, expect } from 'vitest';
import {
  sourceProblems, failureStreak, isStale, describeStreak,
  escapeData, escapeProperty, annotation,
} from '../../scripts/lib/source-health.mjs';

const feedHealth = (...feeds) => ({ generatedAt: '2026-12-06T22:00:00.000Z', feeds });
const videoHealth = (...sources) => ({ generatedAt: '2026-12-06T22:00:00.000Z', sources });

const okFeed    = { id: 'vgc', name: 'VGC', ok: true, error: null, count: 10 };
const blocked   = { id: 'dot-esports', name: 'Dot Esports', ok: false, error: 'HTTP 403', count: 0 };
const emptyFeed = { id: 'the-verge', name: 'The Verge', ok: true, error: null, count: 0 };

// -- sourceProblems -------------------------------------------------------------

describe('sourceProblems', () => {
  it('reports failed feeds with their error', () => {
    const p = sourceProblems(feedHealth(okFeed, blocked), 'feed');
    expect([...p.keys()]).toEqual(['dot-esports']);
    expect(p.get('dot-esports').reason).toBe('HTTP 403');
  });

  it('reports feeds that are ok but returned no items', () => {
    const p = sourceProblems(feedHealth(okFeed, emptyFeed), 'feed');
    expect(p.get('the-verge').reason).toBe('returned no items');
  });

  it('uses videosFetched for video channels', () => {
    const p = sourceProblems(videoHealth(
      { id: 'ign-yt', name: 'IGN', ok: false, error: 'HTTP 404', videosFetched: 0 },
      { id: 'nintendo-yt', name: 'Nintendo', ok: true, videosFetched: 12 },
      { id: 'tga-yt', name: 'The Game Awards', ok: true, videosFetched: 0 },
    ), 'video');
    expect([...p.keys()]).toEqual(['ign-yt', 'tga-yt']);
  });

  it('falls back to a generic reason when no error is recorded', () => {
    const p = sourceProblems(feedHealth({ ...blocked, error: null }), 'feed');
    expect(p.get('dot-esports').reason).toBe('fetch failed');
  });

  it('returns nothing for healthy or malformed input', () => {
    expect(sourceProblems(feedHealth(okFeed), 'feed').size).toBe(0);
    expect(sourceProblems(null, 'feed').size).toBe(0);
    expect(sourceProblems({}, 'video').size).toBe(0);
  });
});

// -- failureStreak --------------------------------------------------------------

describe('failureStreak', () => {
  it('is 1 when the source was healthy last run', () => {
    expect(failureStreak('dot-esports', [feedHealth({ ...blocked, ok: true, count: 5 })], 'feed'))
      .toEqual({ runs: 1, capped: false });
  });

  it('counts consecutive previous failures until a healthy run', () => {
    const prev = [feedHealth(blocked), feedHealth(emptyFeed, blocked), feedHealth(okFeed)];
    expect(failureStreak('dot-esports', prev, 'feed')).toEqual({ runs: 3, capped: false });
  });

  it('treats failed and empty runs alike', () => {
    const prev = [feedHealth({ ...emptyFeed, id: 'x' }), feedHealth({ ...blocked, id: 'x' })];
    expect(failureStreak('x', prev, 'feed')).toEqual({ runs: 3, capped: true });
  });

  it('stops when the source was not listed (e.g. newly added)', () => {
    expect(failureStreak('dot-esports', [feedHealth(okFeed)], 'feed')).toEqual({ runs: 1, capped: false });
  });

  it('is capped when every supplied snapshot was a failure', () => {
    expect(failureStreak('dot-esports', [feedHealth(blocked), feedHealth(blocked)], 'feed'))
      .toEqual({ runs: 3, capped: true });
  });
});

describe('describeStreak', () => {
  it('describes a first failure', () => expect(describeStreak({ runs: 1, capped: false })).toBe('first failed run'));
  it('describes a streak', () => expect(describeStreak({ runs: 5, capped: false })).toBe('5 consecutive runs'));
  it('marks capped streaks with +', () => expect(describeStreak({ runs: 49, capped: true })).toBe('49+ consecutive runs'));
});

// -- isStale --------------------------------------------------------------------

describe('isStale', () => {
  const now = Date.parse('2026-12-06T22:10:00.000Z');
  it('is fresh within the window', () => expect(isStale(feedHealth(), now)).toBe(false));
  it('is stale past the window', () => expect(isStale(feedHealth(), now + 60 * 60_000)).toBe(true));
  it('is stale with no timestamp', () => expect(isStale({ feeds: [] }, now)).toBe(true));
});

// -- annotations ----------------------------------------------------------------

describe('annotation escaping', () => {
  it('escapes %, CR and LF in data', () => expect(escapeData('50%\r\nx')).toBe('50%25%0D%0Ax'));
  it('also escapes : and , in properties', () => expect(escapeProperty('a: b, c')).toBe('a%3A b%2C c'));

  it('formats a warning workflow command', () => {
    expect(annotation('warning', 'Feed failing: Dot Esports', 'Dot Esports (dot-esports): HTTP 403 — 3 consecutive runs'))
      .toBe('::warning title=Feed failing%3A Dot Esports::Dot Esports (dot-esports): HTTP 403 — 3 consecutive runs');
  });
});
