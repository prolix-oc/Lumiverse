import { describe, expect, test } from 'bun:test'
import { highlightTerms } from './highlight-terms'

function plain(text: string, query: string) {
  return highlightTerms(text, query).map((segment) => segment.text).join('')
}

describe('highlightTerms', () => {
  test('marks every occurrence of every term', () => {
    expect(highlightTerms('the keeper and the key', 'keeper key')).toEqual([
      { text: 'the ', match: false },
      { text: 'keeper', match: true },
      { text: ' and the ', match: false },
      { text: 'key', match: true },
    ])
  })

  test('is case-insensitive and keeps the original casing', () => {
    expect(highlightTerms('Brass Key', 'brass')).toEqual([
      { text: 'Brass', match: true },
      { text: ' Key', match: false },
    ])
  })

  test('merges overlapping and adjacent matches', () => {
    expect(highlightTerms('lighthouse', 'light house')).toEqual([
      { text: 'lighthouse', match: true },
    ])
    expect(highlightTerms('abcd', 'ab bc')).toEqual([{ text: 'abc', match: true }, { text: 'd', match: false }])
  })

  test('returns the text unchanged when nothing matches or the query is blank', () => {
    expect(highlightTerms('quiet', 'loud')).toEqual([{ text: 'quiet', match: false }])
    expect(highlightTerms('quiet', '   ')).toEqual([{ text: 'quiet', match: false }])
    expect(highlightTerms('', 'x')).toEqual([])
    expect(plain('quiet', 'loud')).toBe('quiet')
  })

  test('handles terms longer than the text', () => {
    expect(highlightTerms('hi', 'highly')).toEqual([{ text: 'hi', match: false }])
  })
})
