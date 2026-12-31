import { describe, expect, test } from 'bun:test'
import type { SpeechDetectionRules } from '@/types/store'
import {
  getSpokenText,
  isBuiltInTtsProseTag,
  normalizeTtsIgnoredTagName,
  normalizeTtsIgnoredTags,
  normalizeTtsProseTags,
  normalizeTtsTagName,
  parseSegments,
  sanitizeForTts,
} from './speechDetection'

const rules: SpeechDetectionRules = {
  asterisked: 'skip', quoted: 'speech', undecorated: 'narration',
}
const preserveCues = { preserveAudioCues: true }

describe('TTS sanitization', () => {
  test('keeps the reported giggle and all dialogue following it', () => {
    const text = "because reasons, don't worry about it. You kept trying to tip me. Like a delivery guy. <giggle> And then we kept talking."
    expect(sanitizeForTts(text, preserveCues)).toBe(text)
  })

  test.each(['<emotion>', '<sound>', '<new-performance-cue-2042>', '<an entirely new vocal cue>', '<short pause>', '<GIGGLE>', '<giggle/>'])('preserves standalone %s without a cue name catalog', (cue) => {
    expect(sanitizeForTts(`Before ${cue} after.`, preserveCues)).toBe(`Before ${cue} after.`)
  })

  test('removes cues for plain TTS without truncating the rest', () => {
    expect(sanitizeForTts('Before <new vocal cue> after <giggle/> the cue.')).toBe('Before after the cue.')
    expect(getSpokenText('"Before <giggle> after."', rules)).toBe('Before after.')
  })

  test('keeps closing dialogue quotes so the final sentence remains speech', () => {
    const cleaned = sanitizeForTts('"First sentence." "Like a delivery guy. <giggle> Still talking."', preserveCues)
    expect(parseSegments(cleaned, rules)).toEqual([{
      text: 'First sentence. Like a delivery guy. <giggle> Still talking.',
      type: 'quoted', action: 'speech',
    }])
  })

  test('strips structural HTML and nested font/span markup while retaining prose and cues', () => {
    const text = '<section><div class="card"><font color="red" face="serif"><span style="color: blue">"Before <brand new cue> after."</span></font></div></section>'
    expect(sanitizeForTts(text, preserveCues)).toBe('"Before <brand new cue> after."')
    expect(sanitizeForTts(text)).toBe('"Before after."')
  })

  test('strips font/span attributes containing angle brackets without altering dialogue', () => {
    const text = '<font title="a > b"><span data-note=\'c > d\'>"Before <new cue> after."</span></font>'
    expect(sanitizeForTts(text, preserveCues)).toBe('"Before <new cue> after."')
    expect(parseSegments(sanitizeForTts(text, preserveCues), rules)[0].action).toBe('speech')
  })

  test('filters HTML void elements without treating their attributes as cues', () => {
    const text = 'Before <img src="photo.png"><input disabled><br><hr/><link rel="stylesheet" href="style.css"> after.'
    expect(sanitizeForTts(text, preserveCues)).toBe('Before after.')
  })

  test('removes comments, doctypes, and non-prose HTML blocks', () => {
    const text = '<!DOCTYPE html>Before <!-- hidden --> <script>hidden()</script><style>.hidden {}</style><details><summary>Stats</summary>Hidden tracker</details> after.'
    expect(sanitizeForTts(text, preserveCues)).toBe('Before after.')
  })

  test('removes custom paired metadata even when it contains cues or prose HTML', () => {
    const text = '<div>Before <custom-state><span>Hidden <giggle></span></custom-state> <tracker><font color="red">Secret</font></tracker> after <new cue>.</div>'
    expect(sanitizeForTts(text, preserveCues)).toBe('Before after <new cue>.')
  })

  test('removes all contents when custom metadata nests the same tag', () => {
    const text = 'Before <custom-state>Hidden <custom-state>Nested <giggle></custom-state> Still hidden</custom-state> after.'
    expect(sanitizeForTts(text, preserveCues)).toBe('Before after.')
  })

  test.each(['thinking', 'reasoning', 'tracker', 'status', 'loom_sum', 'tool_call', 'script'])('still drops unfinished %s blocks', (tag) => {
    expect(sanitizeForTts(`Before <giggle> visible. <${tag}>Hidden trailing content`, preserveCues)).toBe('Before <giggle> visible.')
  })

  test('filters self-closing and stray closing metadata markers', () => {
    expect(sanitizeForTts('Before <tracker/> </thinking> after <giggle>.', preserveCues)).toBe('Before after <giggle>.')
  })

  test('still filters code and images and keeps link labels and decoded entities', () => {
    const text = 'Before `<giggle>` ```<new cue>``` ![photo](photo.png) [hello](https://example.com) &amp; after <giggle>.'
    expect(sanitizeForTts(text, preserveCues)).toBe('Before hello & after <giggle>.')
  })
})

describe('custom spoken tags', () => {
  const custom = { proseTags: ['speech', 'inner-voice'] }

  test('reads custom tag contents aloud while unlisted tags stay metadata', () => {
    const text = '<speech>"Hello there."</speech> <inner-voice>I hope so.</inner-voice> <aside-note>Hidden</aside-note>'
    expect(sanitizeForTts(text)).toBe('')
    expect(sanitizeForTts(text, custom)).toBe('"Hello there." I hope so.')
    expect(parseSegments(sanitizeForTts(text, custom), rules)).toEqual([
      { text: 'Hello there.', type: 'quoted', action: 'speech' },
      { text: 'I hope so.', type: 'undecorated', action: 'narration' },
    ])
  })

  test('matches tag names case-insensitively and strips attributes', () => {
    expect(sanitizeForTts('<SPEECH who="alice">Hi.</Speech>', { proseTags: ['Speech'] })).toBe('Hi.')
  })

  test('still removes metadata nested inside a custom tag', () => {
    const text = '<speech>Before <thinking>Hidden</thinking> <tracker/> after.</speech>'
    expect(sanitizeForTts(text, custom)).toBe('Before after.')
  })

  test('an unclosed custom tag no longer truncates the rest of the message', () => {
    // `status` is built-in metadata, so an unfinished block normally drops the remainder.
    expect(sanitizeForTts('Before. <status>Still spoken.')).toBe('Before.')
    expect(sanitizeForTts('Before. <status>Still spoken.', { proseTags: ['status'] })).toBe('Before. Still spoken.')
  })

  test('a base tag covers its :modifier variants, closed by full or base name', () => {
    const palette = { proseTags: ['copper', 'denim', 'bite'] }
    expect(sanitizeForTts('Narr. <copper:whisper>"They\'re outside."</copper> After.', palette))
      .toBe('Narr. "They\'re outside." After.')
    expect(sanitizeForTts('<denim:whisper>"Quiet."</denim:whisper> <bite>"Back off."</bite>', palette))
      .toBe('"Quiet." "Back off."')
    expect(parseSegments(sanitizeForTts('He said, <copper:whisper>"Run."</copper> She nodded.', palette), rules)).toEqual([
      { text: 'He said,', type: 'undecorated', action: 'narration' },
      { text: 'Run.', type: 'quoted', action: 'speech' },
      { text: 'She nodded.', type: 'undecorated', action: 'narration' },
    ])
  })

  test('a listed name also unwraps its [[name]] form and keeps the contents', () => {
    const palette = { proseTags: ['jade', 'periwinkle'] }
    const text = 'He leaned in. [[periwinkle:whisper]]"Stay close."[[/periwinkle:whisper]] She froze. [[jade]]"Why?"[[/jade]]'
    expect(sanitizeForTts(text, palette)).toBe('He leaned in. "Stay close." She froze. "Why?"')
    expect(parseSegments(sanitizeForTts(text, palette), rules)).toEqual([
      { text: 'He leaned in.', type: 'undecorated', action: 'narration' },
      { text: 'Stay close.', type: 'quoted', action: 'speech' },
      { text: 'She froze.', type: 'undecorated', action: 'narration' },
      { text: 'Why?', type: 'quoted', action: 'speech' },
    ])
  })

  test.each([
    ['closer with the base name only', '[[jade:bite]]"Hi."[[/jade]]'],
    ['any case and inner spaces', '[[ JADE ]]"Hi."[[ / Jade ]]'],
    ['no closer, as in a cut-off reply', '[[jade]]"Hi."'],
    ['both forms nested', '<jade>[[jade:bite]]"Hi."[[/jade:bite]]</jade>'],
  ])('bracket markers unwrap with %s', (_label, text) => {
    expect(sanitizeForTts(text, { proseTags: ['jade'] })).toBe('"Hi."')
  })

  test('other bracket text is untouched, including [name] directions and longer names', () => {
    const text = '[jade] [[jade-green]] [[jade tree]] [[note]] kept'
    expect(sanitizeForTts(text, { proseTags: ['jade'] })).toBe(text)
    expect(sanitizeForTts('[[jade]] kept')).toBe('[[jade]] kept')
  })

  test('metadata inside a bracket tag is still removed, and an ignored name still wins', () => {
    expect(sanitizeForTts('[[jade]]Before <tracker>Hidden</tracker> after.[[/jade]]', { proseTags: ['jade'] })).toBe('Before after.')
    expect(sanitizeForTts('A [[jade]]"Hi."[[/jade]] B', { proseTags: ['jade'], ignoredTags: ['jade'] })).toBe('A B')
    expect(sanitizeForTts('A [[state]][[jade]]"Hi."[[/jade]][[/state]] B', { proseTags: ['jade'], ignoredTags: ['state'] })).toBe('A B')
  })

  test('Fish models do not receive an unwrapped bracket tag as a direction', () => {
    const fish = { proseTags: ['jade'], fishModel: 's2-pro' }
    expect(parseSegments(sanitizeForTts('[[jade]][quiet] "Hi."[[/jade]]', fish), rules, fish))
      .toEqual([{ text: '[quiet] Hi.', type: 'quoted', action: 'speech' }])
  })

  test('modified tags whose base is not listed are metadata, not read as raw markup', () => {
    expect(sanitizeForTts('A <amber:bite>"Enough."</amber> B')).toBe('A B')
    expect(sanitizeForTts('A <span:x>"hi"</span> B')).toBe('A "hi" B')
    expect(sanitizeForTts('A <http://example.com> B')).toBe('A <http://example.com> B')
  })

  test.each(['</tracker>', '</tracker:inner>'])('drops nested metadata with a shared base and %s', (close) => {
    const text = `Before <tracker:outer>Hidden <tracker:inner>Also hidden${close} Still hidden</tracker> after.`
    expect(sanitizeForTts(text, preserveCues)).toBe('Before after.')
  })

  test('a self-closing modified tag does not consume the outer close or truncate prose', () => {
    const text = 'Before <tracker:outer>Hidden <tracker:mark data="> /" /> hidden</tracker> <img:hint> after.'
    expect(sanitizeForTts(text)).toBe('Before after.')
  })

  test('a stray modified closing tag does not turn an unmodified cue into metadata', () => {
    expect(sanitizeForTts('Before <giggle> after. </giggle:other>', preserveCues)).toBe('Before <giggle> after.')
  })

  test('a custom tag is never kept as an audio cue', () => {
    expect(sanitizeForTts('Before <speech> after.', { ...custom, ...preserveCues })).toBe('Before after.')
    expect(sanitizeForTts('Before <giggle> after.', { ...custom, ...preserveCues })).toBe('Before <giggle> after.')
  })

  test('normalizes typed tag names and rejects anything that is not a tag name', () => {
    expect(normalizeTtsTagName(' Speech ')).toBe('speech')
    expect(normalizeTtsTagName('<inner-voice>')).toBe('inner-voice')
    expect(normalizeTtsTagName('</ooc_note >')).toBe('ooc_note')
    expect(normalizeTtsTagName('<copper:whisper>')).toBe('copper')
    expect(normalizeTtsTagName('[[Jade]]')).toBe('jade')
    expect(normalizeTtsTagName('[[/periwinkle:whisper]]')).toBe('periwinkle')
    for (const invalid of ['', '  ', '<>', '1st', '-dash', 'two words', 'a"b', '<a href>', 'https://example.test',
      '<speech', 'speech>', 'speech:', '<speech:bad/modifier>', '</speech/>',
      '[[speech', '[speech]', '[[speech]', '[[two words]]', '[[]]']) {
      expect(normalizeTtsTagName(invalid)).toBeNull()
    }
  })

  test('normalizes stored lists: drops invalid, built-in and duplicate names', () => {
    expect(isBuiltInTtsProseTag('SPAN')).toBe(true)
    expect(isBuiltInTtsProseTag('speech')).toBe(false)
    expect(isBuiltInTtsProseTag('span:x')).toBe(true)
    expect(normalizeTtsProseTags(['Speech', '<speech>', 'p', 'bad name', 42, null, 'inner-voice']))
      .toEqual(['speech', 'inner-voice'])
    for (const malformed of [undefined, null, 'speech', { 0: 'speech' }]) {
      expect(normalizeTtsProseTags(malformed)).toEqual([])
    }
  })
})

describe('Fish Audio directions and parsing', () => {
  const drama = { fishModel: 'drama-3-preview' }

  test('custom prose takes precedence over a Fish delivery tag with the same name', () => {
    const text = '<whisper>Read me plainly.</whisper> <soft>Keep the direction.</soft>'
    expect(sanitizeForTts(text, { ...drama, proseTags: ['whisper'] }))
      .toBe('Read me plainly. <soft>Keep the direction.</soft>')
    expect(sanitizeForTts(text, drama)).toBe(text)
  })

  test('preserves Drama delivery/language spans and unwraps them for other voices', () => {
    const text = 'Before <whisper>keep <emphasis>these words</emphasis></whisper> <french>Bonjour</french> after.'
    expect(sanitizeForTts(text, drama)).toBe(text)
    expect(sanitizeForTts(text)).toBe('Before keep these words Bonjour after.')
    expect(sanitizeForTts(text, { fishModel: 's2.1-pro' })).toBe('Before keep these words Bonjour after.')
  })

  test.each(['s3-pro', 's3-pro-free'])('preserves delivery spans for %s and unwraps the language tags only Drama documents', (fishModel) => {
    expect(sanitizeForTts('Before <whisper>keep [softly] these</whisper> <french>Bonjour</french> after.', { fishModel }))
      .toBe('Before <whisper>keep [softly] these</whisper> Bonjour after.')
  })

  test('metadata inside and around Drama spans is still removed', () => {
    expect(sanitizeForTts('<tracker><whisper>Hidden</whisper></tracker> <whisper>Visible <thinking>Secret</thinking> words.</whisper>', drama))
      .toBe('<whisper>Visible words.</whisper>')
    expect(sanitizeForTts('<whisper>Visible.</whisper> <thinking><whisper>Hidden', drama)).toBe('<whisper>Visible.</whisper>')
  })

  test('directions containing quotes/asterisks stay attached to quoted speech', () => {
    const text = 'Narration. [say "hello", *very* softly] "Hello there."'
    expect(parseSegments(sanitizeForTts(text, drama), rules, drama)).toEqual([
      { text: 'Narration.', type: 'undecorated', action: 'narration' },
      { text: '[say "hello", *very* softly] Hello there.', type: 'quoted', action: 'speech' },
    ])
  })

  test('balances paired instructions independently across voice boundaries', () => {
    const text = '<whisper>"Hello." Narration. "<emphasis>Again.</emphasis>"</whisper>'
    expect(parseSegments(sanitizeForTts(text, drama), rules, drama)).toEqual([
      { text: '<whisper>Hello.</whisper>', type: 'quoted', action: 'speech' },
      { text: '<whisper>Narration.</whisper>', type: 'undecorated', action: 'narration' },
      { text: '<whisper><emphasis>Again.</emphasis></whisper>', type: 'quoted', action: 'speech' },
    ])
  })

  test('directions preceding skipped text carry forward to the next spoken span', () => {
    expect(parseSegments('[gentle] *Hidden stage direction.* "Hello."', rules, drama).filter((segment) => segment.action !== 'skip'))
      .toEqual([{ text: '[gentle] Hello.', type: 'quoted', action: 'speech' }])
  })

  test('retains Fish phoneme/speaker markers without exposing them to other providers', () => {
    const text = '<|speaker:0|>"An <|phoneme_start|>EH1 N JH AH0 N IH0 R<|phoneme_end|>."'
    expect(parseSegments(sanitizeForTts(text, drama), rules, drama)[0].text).toBe('<|speaker:0|> An <|phoneme_start|>EH1 N JH AH0 N IH0 R<|phoneme_end|>.')
    expect(sanitizeForTts(text)).toBe('"An EH1 N JH AH0 N IH0 R ."')
  })

  test('strips Fish directions only when converting a mixed-provider segment', () => {
    expect(sanitizeForTts('[warm] <whisper>Visible words.</whisper>', { stripFishDirections: true })).toBe('Visible words.')
    expect(sanitizeForTts('[warm] Visible words.', { fishModel: 's2-pro', stripFishDirections: true })).toBe('[warm] Visible words.')
    expect(sanitizeForTts('Visible [ordinary annotation].')).toBe('Visible [ordinary annotation].')
  })
})

describe('user-ignored TTS tags', () => {
  // The reported preset output: a bracket tracker wrapped in HTML comments.
  const tracker = [
    'She sighs. "Fine, I\'ll wait."',
    '[[internal_states]]',
    '<!-- GFX_START -->',
    '[[state:world]]',
    '  [[ct]]2[[/ct]]',
    '  [[loc]]Home — Primary Bedroom[[/loc]]',
    '  [[time]]05:52 PM[[/time]]',
    '  [[room]][House, single-story] Entry Hall (6x4) &gt; Living Room (14x10, couch/window W)[[/room]]',
    '  [[user_pos]]Primary Bedroom, standing near foot of shared bed[[/user_pos]]',
    '  [[pacing]]FLOW[[/pacing]]',
    '[[/state:world]]',
    '<!-- GFX_END -->',
    '[[/internal_states]]',
    'The rain keeps falling.',
  ].join('\n')

  test('without the setting, bracket tags are read as text', () => {
    expect(sanitizeForTts(tracker)).toContain('Home — Primary Bedroom')
  })

  test('listing the outer tag skips the whole tracker, nested tags and comments included', () => {
    expect(sanitizeForTts(tracker, { ignoredTags: ['internal_states'] }))
      .toBe('She sighs. "Fine, I\'ll wait." The rain keeps falling.')
  })

  test('listing an inner tag skips that block only; a base name covers its modifiers', () => {
    const out = sanitizeForTts(tracker, { ignoredTags: ['STATE'] })
    expect(out).not.toContain('Primary Bedroom')
    expect(out).toContain('[[internal_states]]')
    expect(sanitizeForTts('a [[loc]]x[[/loc]] [[time]]y[[/time]] b', { ignoredTags: ['loc'] })).toBe('a [[time]]y[[/time]] b')
  })

  test('the segmenter never sees ignored contents, even quotes and asterisks inside them', () => {
    const text = '"Hi." [[note]]*sighs* "not spoken"[[/note]] Narration.'
    const cleaned = sanitizeForTts(text, { ignoredTags: ['note'] })
    expect(parseSegments(cleaned, rules)).toEqual([
      { text: 'Hi.', type: 'quoted', action: 'speech' },
      { text: 'Narration.', type: 'undecorated', action: 'narration' },
    ])
  })

  test.each([
    ['double brackets', 'a [[ooc]]x[[/ooc]] b'],
    ['single brackets', 'a [ooc]x[/ooc] b'],
    ['angle brackets', 'a <ooc>x</ooc> b'],
    ['modifiers', 'a [[ooc:aside]]x[[/ooc:aside]] b'],
    ['HTML attributes', 'a <ooc class="x">x</ooc> b'],
    ['closer with the base name only', 'a [OOC:aside]x[/ooc] b'],
    ['inner spaces', 'a [[ ooc ]]x[[ / ooc ]] b'],
    ['same-name nesting', 'a [[ooc]]1[[ooc]]2[[/ooc]]3[[/ooc]] b'],
    ['multi-line contents', 'a [ooc]\nline one\nline two\n[/ooc] b'],
  ])('%s are skipped with their contents', (_label, text) => {
    expect(sanitizeForTts(text, { ignoredTags: ['ooc'] })).toBe('a b')
  })

  test('an ignored name wins over a prose tag that is normally read aloud', () => {
    expect(sanitizeForTts('a <span>hidden</span> b <p>kept</p>', { ignoredTags: ['span'] })).toBe('a b kept')
  })

  test('only whole names match, and other bracket text is left alone', () => {
    const text = 'a [statement] [[stats]]1[[/stats]] [state of mind] [link](https://x.test) b'
    expect(sanitizeForTts(text, { ignoredTags: ['state', 'stat'] }))
      .toBe('a [statement] [[stats]]1[[/stats]] [state of mind] link b')
  })

  test('an unclosed block (a cut-off reply) drops the rest; a stray closer drops only itself', () => {
    expect(sanitizeForTts('Spoken. [[internal_states]] [[loc]]Home', { ignoredTags: ['internal_states'] })).toBe('Spoken.')
    expect(sanitizeForTts('Spoken. [[/internal_states]] More.', { ignoredTags: ['internal_states'] })).toBe('Spoken. More.')
  })

  test('HTML comments are skipped whether or not any tags are listed', () => {
    expect(sanitizeForTts('a <!-- GFX_START --> b <!-- GFX_END --> c')).toBe('a b c')
  })

  test('normalizes names typed in any delimiter style', () => {
    expect(['[[Internal_States]]', '[/ooc]', '</loc>', 'state:world', ' <ct> ', '<ooc/>'].map(normalizeTtsIgnoredTagName))
      .toEqual(['internal_states', 'ooc', 'loc', 'state', 'ct', 'ooc'])
    expect(['', '1st', 'not valid', '[[]]', '[state', 'state>', 'https://example.test', '<denim:bad/tone>', 'state:world/foo']
      .map(normalizeTtsIgnoredTagName)).toEqual([null, null, null, null, null, null, null, null, null])
    expect(normalizeTtsIgnoredTags(['OOC', '[ooc]', 'bad name', 7, 'loc'])).toEqual(['ooc', 'loc'])
    expect(normalizeTtsIgnoredTags(undefined)).toEqual([])
  })
})
