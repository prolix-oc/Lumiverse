import { useState, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'
import { mcpServersApi } from '@/api/mcp-servers'
import type { McpServerProfile, CreateMcpServerInput } from '@/api/mcp-servers'
import { useStore } from '@/store'
import ConfirmationModal from '@/components/shared/ConfirmationModal'
import { FormField } from '@/components/shared/FormComponents'
import NumericInput from '@/components/shared/NumericInput'
import { INLINE_TOOL_ROUND_LIMIT_SETTING, MAX_ACCOUNT_INLINE_TOOL_ROUNDS } from '../../../../../src/shared/inline-tool-rounds'
import McpServerForm from './McpServerForm'
import McpServerItem from './McpServerItem'
import formStyles from '@/components/shared/FormComponents.module.css'
import styles from '../../panels/ConnectionManager.module.css'

export default function McpServerSettings() {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const servers = useStore((s) => s.mcpServers)
  const setServers = useStore((s) => s.setMcpServers)
  const addServer = useStore((s) => s.addMcpServer)
  const updateServer = useStore((s) => s.updateMcpServer)
  const removeServer = useStore((s) => s.removeMcpServer)
  const statuses = useStore((s) => s.mcpServerStatuses)
  const setStatus = useStore((s) => s.setMcpServerStatus)
  const toolRoundLimit = useStore((s) => s.inlineToolMaxRounds)
  const setSetting = useStore((s) => s.setSetting)

  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<McpServerProfile | null>(null)

  useEffect(() => {
    let cancelled = false

    async function init() {
      setLoading(true)
      try {
        const [serversResult, statusResult] = await Promise.allSettled([
          mcpServersApi.list({ limit: 100 }),
          mcpServersApi.allStatus(),
        ])

        if (cancelled) return

        if (serversResult.status === 'fulfilled') {
          setServers(serversResult.value.data)
        }

        if (statusResult.status === 'fulfilled') {
          for (const s of statusResult.value.servers) {
            setStatus(s.id, s)
          }
        }
      } catch (err) {
        console.error('[McpServerSettings] Init failed:', err)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    init()
    return () => { cancelled = true }
  }, [setServers, setStatus])

  const handleCreate = useCallback(async (input: CreateMcpServerInput) => {
    const server = await mcpServersApi.create(input)
    addServer(server)
    setCreating(false)
  }, [addServer])

  const handleUpdate = useCallback(async (id: string, input: Partial<CreateMcpServerInput>) => {
    const server = await mcpServersApi.update(id, input)
    updateServer(id, server)
  }, [updateServer])

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget) return
    try {
      await mcpServersApi.delete(deleteTarget.id)
      removeServer(deleteTarget.id)
    } catch (err) {
      console.error('[McpServerSettings] Delete failed:', err)
    } finally {
      setDeleteTarget(null)
    }
  }, [deleteTarget, removeServer])

  const handleConnect = useCallback(async (id: string) => {
    try {
      const status = await mcpServersApi.connect(id)
      setStatus(id, status)
    } catch (err) {
      console.error('[McpServerSettings] Connect failed:', err)
    }
  }, [setStatus])

  const handleDisconnect = useCallback(async (id: string) => {
    try {
      await mcpServersApi.disconnect(id)
      setStatus(id, { id, connected: false, tool_count: 0, tools: [] })
    } catch (err) {
      console.error('[McpServerSettings] Disconnect failed:', err)
    }
  }, [setStatus])

  const handleTest = useCallback(async (id: string) => {
    const result = await mcpServersApi.test(id)
    return result
  }, [])

  if (loading) {
    return <div className={styles.loading}>{t('mcp.loading')}</div>
  }

  const roundLimitLabel = t('mcp.maxToolRounds')
  const roundLimitHint = t('mcp.maxToolRoundsHint', { max: MAX_ACCOUNT_INLINE_TOOL_ROUNDS })

  return (
    <div className={styles.manager}>
      <div className={styles.form}>
        <FormField label={roundLimitLabel} hint={roundLimitHint}>
          <NumericInput
            className={formStyles.input}
            aria-label={roundLimitLabel}
            aria-description={roundLimitHint}
            placeholder={t('mcp.serverDefault')}
            value={toolRoundLimit}
            onChange={(value) => setSetting(INLINE_TOOL_ROUND_LIMIT_SETTING, value)}
            min={1}
            max={MAX_ACCOUNT_INLINE_TOOL_ROUNDS}
            step={1}
            integer
            allowEmpty
            commitOnBlur
          />
        </FormField>
      </div>

      <button
        className={styles.createBtn}
        onClick={() => setCreating(true)}
        disabled={creating}
      >
        <Plus size={14} />
        {t('mcp.addServer')}
      </button>

      {creating && (
        <McpServerForm
          onSave={handleCreate}
          onCancel={() => setCreating(false)}
        />
      )}

      {servers.length === 0 && !creating && (
        <div className={styles.empty}>
          <div>{t('mcp.noServers')}</div>
          <div className={styles.emptyHint}>{t('mcp.noServersHint')}</div>
        </div>
      )}

      <div className={styles.list}>
        {servers.map((server) => (
          <McpServerItem
            key={server.id}
            server={server}
            status={statuses[server.id]}
            onUpdate={handleUpdate}
            onDelete={() => setDeleteTarget(server)}
            onConnect={() => handleConnect(server.id)}
            onDisconnect={() => handleDisconnect(server.id)}
            onTest={() => handleTest(server.id)}
          />
        ))}
      </div>

      {deleteTarget && (
        <ConfirmationModal
          title={t('mcp.deleteTitle')}
          message={t('mcp.deleteMessage', { name: deleteTarget.name })}
          isOpen={true}
          variant="danger"
          confirmText={tc('actions.delete')}
          onConfirm={confirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}
