import { useTranslation } from 'react-i18next'
import { isBuiltInTtsProseTag, normalizeTtsTagName } from '@/lib/speechDetection'
import TtsTagListSetting, { splitTtsTagDraft } from './TtsTagListSetting'

export interface TtsSpokenTagDraft {
  /** Normalized names to add, in typed order. */
  added: string[]
  /** Entries as typed that can't be tag names. */
  invalid: string[]
  /** Names the built-in list already reads aloud. */
  builtIn: string[]
  /** Names already in the user's list (or repeated in the draft). */
  duplicate: string[]
}

/**
 * Split a pasted palette and sort each entry by whether it can be added.
 */
export function parseTtsSpokenTagDraft(draft: string, tags: readonly string[]): TtsSpokenTagDraft {
  const result: TtsSpokenTagDraft = { added: [], invalid: [], builtIn: [], duplicate: [] }
  const seen = new Set(tags)
  for (const entry of splitTtsTagDraft(draft, normalizeTtsTagName)) {
    const name = normalizeTtsTagName(entry)
    if (!name) result.invalid.push(entry)
    else if (isBuiltInTtsProseTag(name)) result.builtIn.push(name)
    else if (seen.has(name)) result.duplicate.push(name)
    else {
      seen.add(name)
      result.added.push(name)
    }
  }
  return result
}

const listTags = (names: string[]) => [...new Set(names)].map((name) => `<${name}>`).join(', ')

/**
 * Custom tag names whose contents TTS reads aloud. Tags not listed here or in
 * the built-in list are treated as metadata and skipped with their contents.
 */
export default function TtsSpokenTagsSetting({ tags, onChange }: {
  tags: readonly string[]
  onChange: (tags: string[]) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <TtsTagListSetting
      kind="spokenTags"
      tags={tags}
      onChange={onChange}
      parseDraft={parseTtsSpokenTagDraft}
      formatTag={(tag) => `<${tag}>`}
      describeRejections={({ invalid, builtIn, duplicate }) => [
        invalid.length > 0 && t('voice.spokenTagsInvalid', { tags: invalid.join(', ') }),
        builtIn.length > 0 && t('voice.spokenTagsBuiltIn', { tags: listTags(builtIn) }),
        duplicate.length > 0 && t('voice.spokenTagsDuplicate', { tags: listTags(duplicate) }),
      ].filter((line): line is string => !!line)}
    />
  )
}
