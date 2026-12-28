import type { TtsVoice } from '@/types/api'

type VoiceGender = 'female' | 'male' | 'neutral'

export function getTtsVoiceLabel(voice: TtsVoice, translateGender: (gender: VoiceGender) => string): string {
  const gender = voice.gender?.trim()
  let label = gender
  switch (gender?.toLowerCase()) {
    case 'feminine':
    case 'female':
      label = translateGender('female')
      break
    case 'masculine':
    case 'male':
      label = translateGender('male')
      break
    case 'neutral':
      label = translateGender('neutral')
      break
  }
  return label ? `${voice.name} (${label})` : voice.name
}

export function getTtsVoiceSublabel(voice: TtsVoice): string | undefined {
  return [voice.description, voice.language].filter(Boolean).join(' · ') || undefined
}
