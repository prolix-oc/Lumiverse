import { useTranslation } from 'react-i18next'
import { normalizeTtsIgnoredTagName } from '@/lib/speechDetection'
import TtsTagListSetting, { splitTtsTagDraft } from './TtsTagListSetting'

export interface TtsIgnoredTagDraft {
  /** Normalized names to add, in typed order. */
  added: string[]
  /** Entries as typed that can't be tag names. */
  invalid: string[]
  /** Names already in the user's list (or repeated in the draft). */
  duplicate: string[]
}

/**
 * Split a pasted list and sort each entry into what will be added and why the
 * rest won't.
 */
export function parseTtsIgnoredTagDraft(draft: string, tags: readonly string[]): TtsIgnoredTagDraft {
  const result: TtsIgnoredTagDraft = { added: [], invalid: [], duplicate: [] }
  const seen = new Set(tags)
  for (const entry of splitTtsTagDraft(draft, normalizeTtsIgnoredTagName)) {
    const name = normalizeTtsIgnoredTagName(entry)
    if (!name) result.invalid.push(entry)
    else if (seen.has(name)) result.duplicate.push(name)
    else {
      seen.add(name)
      result.added.push(name)
    }
  }
  return result
}

/**
 * Tag names whose blocks TTS never reads, contents included, whether written
 * as `[[tag]]`, `[tag]` or `<tag>`.
 */
export default function TtsIgnoredTagsSetting({ tags, onChange }: {
  tags: readonly string[]
  onChange: (tags: string[]) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <TtsTagListSetting
      kind="ignoredTags"
      tags={tags}
      onChange={onChange}
      parseDraft={parseTtsIgnoredTagDraft}
      formatTag={(tag) => tag}
      describeRejections={({ invalid, duplicate }) => [
        invalid.length > 0 && t('voice.ignoredTagsInvalid', { tags: invalid.join(', ') }),
        duplicate.length > 0 && t('voice.ignoredTagsDuplicate', { tags: [...new Set(duplicate)].join(', ') }),
      ].filter((line): line is string => !!line)}
    />
  )
}
