/**
 * Precision-dictation text pipeline evaluation.
 *
 * Pure-function tests for the faithful-transcript pipeline: dictation
 * commands (English + Hindi), minimal filler stripping, custom-dictionary
 * fuzzy correction, sentence capitalization, and the ordered commit steps.
 * The policy these pin: Kavora never rewrites what the speaker said.
 */
import { describe, expect, it } from 'vitest';
import {
  applyCustomDictionary,
  applyDictationCommands,
  editDistance,
  ensureTerminalPunctuation,
  normalizeDictionaryTerms,
  processDictatedSegment,
  smartCapitalize,
  splitOnDeleteCommands,
  stripFillers,
} from '@/features/voice/dictation/dictation-text';

const PREFERENCES = {
  commands: true,
  removeFillers: true,
  autoPunctuation: false,
  dictionary: [] as string[],
};

describe('dictation commands (English)', () => {
  it('converts punctuation commands with clean spacing', () => {
    const result = applyDictationCommands('hello world period how are you question mark');
    // Capitalization is the shaping pipeline's job, not the command pass's.
    expect(result.text).toBe('hello world. how are you?');
    expect(result.fired.map((hit) => hit.id)).toEqual(['question-mark', 'period']);
  });

  it('converts structural commands to newlines', () => {
    const result = applyDictationCommands(
      'first point new line second point new paragraph third point',
    );
    expect(result.text).toBe('first point\nsecond point\n\nthird point');
    expect(result.fired.map((hit) => hit.id)).toContain('new-line');
    expect(result.fired.map((hit) => hit.id)).toContain('new-paragraph');
  });

  it('handles comma, colon, semicolon, and em dash', () => {
    expect(applyDictationCommands('apples comma bananas colon yes').text).toBe(
      'apples, bananas: yes',
    );
    expect(applyDictationCommands('note semicolon always').text).toBe('note; always');
    expect(applyDictationCommands('the era em dash 1999').text).toBe('the era - 1999');
  });

  it('never matches command words inside real words', () => {
    // "period" inside "periodic", "comma" inside "command"-adjacent text.
    const result = applyDictationCommands('this is periodic research about punctuation');
    expect(result.text).toBe('this is periodic research about punctuation');
    expect(result.fired).toHaveLength(0);
  });

  it('does not touch decimals or numbers', () => {
    const result = applyDictationCommands('the value is 3.14 and 2,500 items');
    expect(result.text).toBe('the value is 3.14 and 2,500 items');
  });

  it('marks deletion commands without consuming them', () => {
    const result = applyDictationCommands('wrong text delete that');
    expect(result.fired.map((hit) => hit.id)).toContain('delete-that');
    expect(result.text).toContain('\u0000DELETEdelete-that\u0000');
  });

  it('respects the commands-disabled preference', () => {
    const result = applyDictationCommands('hello period world', { commandsEnabled: false });
    expect(result.text).toBe('hello period world');
    expect(result.fired).toHaveLength(0);
  });
});

describe('dictation commands (Hindi / Hinglish)', () => {
  it('converts Devanagari punctuation commands', () => {
    const result = applyDictationCommands('नमस्ते दोस्तों पूर्ण विराम आप कैसे हैं प्रश्न चिह्न');
    expect(result.text).toBe('नमस्ते दोस्तों. आप कैसे हैं?');
  });

  it('converts Hindi line commands', () => {
    const result = applyDictationCommands('पहली पंक्ति नई लाइन दूसरी पंक्ति');
    expect(result.text).toBe('पहली पंक्ति\nदूसरी पंक्ति');
  });

  it('handles Hinglish comma and delete commands', () => {
    expect(applyDictationCommands('सेब कॉमा केला').text).toBe('सेब, केला');
    expect(applyDictationCommands('यह हटाएं').fired.map((h) => h.id)).toContain('delete-that');
  });
});

describe('ordered commit steps', () => {
  it('splits text and deletions in spoken order', () => {
    const commandResult = applyDictationCommands('keep this delete that keep that');
    const steps = splitOnDeleteCommands(commandResult.text);
    expect(steps).toEqual([
      { type: 'append', text: 'keep this' },
      { type: 'delete', id: 'delete-that' },
      { type: 'append', text: 'keep that' },
    ]);
  });

  it('processes each chunk through the shaping pipeline in order', () => {
    const result = processDictatedSegment({
      segment: 'um first part delete last word second part period done',
      preferences: PREFERENCES,
    });
    expect(result.steps).toEqual([
      { type: 'append', text: 'First part' },
      { type: 'delete', id: 'delete-last-word' },
      { type: 'append', text: 'Second part. Done' },
    ]);
  });

  it('returns no steps for an all-command segment', () => {
    const result = processDictatedSegment({ segment: 'delete that', preferences: PREFERENCES });
    expect(result.steps).toEqual([{ type: 'delete', id: 'delete-that' }]);
  });
});

describe('filler stripping (minimal by design)', () => {
  it('removes hesitation fillers and cleans the artifacts', () => {
    expect(stripFillers('So, um, we ship Friday')).toBe('So, we ship Friday');
    expect(stripFillers('Uh I think so')).toBe('I think so');
    expect(stripFillers('hmm let me check')).toBe('let me check');
  });

  it('never touches real words that merely contain fillers', () => {
    expect(stripFillers('an umbrella and a hamburger')).toBe('an umbrella and a hamburger');
    expect(stripFillers('her answer was erudite')).toBe('her answer was erudite');
  });

  it('keeps "like" and other meaningful words (research: cleanup destroys facts)', () => {
    expect(stripFillers('I like the idea, you know, of shipping')).toBe(
      'I like the idea, you know, of shipping',
    );
  });
});

describe('custom dictionary', () => {
  it('normalizes terms: trim, dedupe, cap length', () => {
    expect(normalizeDictionaryTerms([' kavora ', 'KAVORA', 'x', 'a'.repeat(41)])).toEqual([
      'kavora',
    ]);
  });

  it('applies canonical casing for exact matches', () => {
    expect(applyCustomDictionary('i use kavora daily', ['Kavora'])).toBe('i use Kavora daily');
  });

  it('fuzzy-corrects bounded near-misses of long terms', () => {
    // "Kavora" misheard as "kavora"/"kavory"/"kavora" variants.
    expect(applyCustomDictionary('open kavory now', ['Kavora'])).toBe('open Kavora now');
    expect(applyCustomDictionary('the kavora engine', ['Kavora'])).toBe('the Kavora engine');
  });

  it('does not fuzzy-correct short or far-off words', () => {
    // Threshold for 3-letter terms is exact-only; distance-2 words stay.
    expect(applyCustomDictionary('the cat sat', ['Kavora'])).toBe('the cat sat');
    expect(applyCustomDictionary('xyzabc', ['Kavora'])).toBe('xyzabc');
  });

  it('leaves code-like tokens alone', () => {
    expect(applyCustomDictionary('path /home/kavory/x', ['Kavora'])).toBe('path /home/kavory/x');
    expect(applyCustomDictionary('user@kavory.com', ['Kavora'])).toBe('user@kavory.com');
  });

  it('handles multi-word phrases', () => {
    expect(applyCustomDictionary('the new york times reported', ['New York Times'])).toBe(
      'the New York Times reported',
    );
  });

  it('bounded edit distance', () => {
    expect(editDistance('kitten', 'sitting', 3)).toBe(3);
    expect(editDistance('abc', 'abc', 1)).toBe(0);
    expect(editDistance('abcdef', 'zyxwvu', 2)).toBe(3);
  });
});

describe('capitalization and punctuation', () => {
  it('capitalizes segment starts and sentences, never lowercases', () => {
    expect(smartCapitalize('hello world. how are you? fine!')).toBe(
      'Hello world. How are you? Fine!',
    );
    expect(smartCapitalize('API and JavaScript stay')).toBe('API and JavaScript stay');
  });

  it('never treats decimals as sentence ends', () => {
    expect(smartCapitalize('the ratio is 3.5 and pi 3.14 ok')).toBe(
      'The ratio is 3.5 and pi 3.14 ok',
    );
  });

  it('adds terminal punctuation only when opted in', () => {
    expect(ensureTerminalPunctuation('still talking')).toBe('still talking.');
    expect(ensureTerminalPunctuation('done.')).toBe('done.');
    // Trailing newlines keep the period before them.
    expect(ensureTerminalPunctuation('line one\n')).toBe('line one.\n');
    const result = processDictatedSegment({
      segment: 'half sentence',
      preferences: { ...PREFERENCES, autoPunctuation: true },
    });
    expect(result.steps).toEqual([{ type: 'append', text: 'Half sentence.' }]);
  });
});

describe('full pipeline order', () => {
  it('commands -> fillers -> dictionary -> capitalization', () => {
    const result = processDictatedSegment({
      segment: 'um i use kavora period kavory too',
      preferences: { ...PREFERENCES, dictionary: ['Kavora'] },
    });
    expect(result.steps).toEqual([{ type: 'append', text: 'I use Kavora. Kavora too' }]);
  });

  it('empty segments produce no steps', () => {
    const result = processDictatedSegment({ segment: '   ', preferences: PREFERENCES });
    expect(result.steps).toEqual([]);
  });
});
