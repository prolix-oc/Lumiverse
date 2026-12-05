export type LorebookAttachmentSource =
  | { kind: 'character' | 'persona'; id: string; name: string }
  | { kind: 'chat' | 'global'; id?: never }

export interface LorebookSummary {
  id: string
  name: string
  folder: string
}

export interface AttachedLorebook extends LorebookSummary {
  sources: LorebookAttachmentSource[]
}

export interface LorebookEntryToggle {
  id: string
  comment: string
  disabled: boolean
  revision: number
}
