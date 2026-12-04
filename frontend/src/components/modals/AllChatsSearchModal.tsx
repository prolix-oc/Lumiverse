import { useTranslation } from 'react-i18next'
import { ModalShell } from '@/components/shared/ModalShell'
import { CloseButton } from '@/components/shared/CloseButton'
import { ChatSearchField, ChatSearchResults, useChatPickerSearch, type OpenChatResult } from './ChatHistorySearch'
import styles from './ChatHistorySearch.module.css'

const scope = { all: true } as const

export default function AllChatsSearchModal({ onSelect, onClose, initialQuery }: {
  onSelect: OpenChatResult; onClose: () => void; initialQuery?: string
}) {
  const { t } = useTranslation('modals')
  const search = useChatPickerSearch(initialQuery)
  return <ModalShell aria-label={t('historySearch.all')} isOpen onClose={onClose} style={{ height: 'min(660px, 100%)' }}>
    <CloseButton onClick={onClose} variant="solid" position="absolute" />
    <h3 className={styles.heading}>{t('historySearch.all')}</h3>
    <div className={styles.searchRow}><ChatSearchField search={search} /></div>
    <div className={styles.scroller}><ChatSearchResults search={search} scope={scope} onOpen={onSelect} /></div>
  </ModalShell>
}
