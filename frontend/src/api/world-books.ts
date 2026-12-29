import { get, post, postRaw, put, patch, del, type RequestOptions } from './client'
import type { LorebookEntryToggle, LorebookSummary } from '../../../src/shared/lorebook-controls'
import type {
  WorldBook, CreateWorldBookInput, UpdateWorldBookInput,
  WorldBookEntry, CreateWorldBookEntryInput, UpdateWorldBookEntryInput,
  PaginatedResult, WorldBookDiagnostics, WorldBookReindexProgress,
  WorldBookReindexResult, WorldBookVectorSummary,
  DuplicateWorldBookEntryInput, ReorderWorldBookEntriesInput,
  WorldBookEntryBulkActionInput, WorldBookEntryBulkActionResult,
  RenameWorldBookFolderResponse, DeleteWorldBookFolderResponse,
  WorldBookEntryFolderActionInput, WorldBookEntryOrganizationSummary,
} from '@/types/api'
import { triggerBlobDownload, triggerUrlDownload } from '@/lib/downloads'

export type WorldBookExportFormat = 'lumiverse' | 'character_book' | 'sillytavern'

function sanitizeDownloadName(name: string): string {
  return name
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+$/, '')
    || 'world-book'
}

export const worldBooksApi = {
  list(params?: { limit?: number; offset?: number }) {
    return get<PaginatedResult<WorldBook>>('/world-books', params)
  },

  listCatalog(params: { search: string; limit: number; offset: number }, options?: RequestOptions) {
    return get<PaginatedResult<LorebookSummary>>('/world-books/catalog', params, options)
  },

  listEntryToggles(bookId: string, params: { search: string; limit: number; offset: number }, options?: RequestOptions) {
    return get<PaginatedResult<LorebookEntryToggle>>(`/world-books/${bookId}/entry-toggles`, params, options)
  },

  async listAll(options?: RequestOptions) {
    const pageSize = 200
    const data: WorldBook[] = []
    let offset = 0
    let total = Number.POSITIVE_INFINITY
    while (offset < total) {
      const page = await get<PaginatedResult<WorldBook>>('/world-books', { limit: pageSize, offset }, options)
      data.push(...page.data)
      total = page.total
      if (page.data.length === 0) break
      offset += page.data.length
    }
    return data
  },

  get(id: string, options?: RequestOptions) {
    return get<WorldBook>(`/world-books/${id}`, undefined, options)
  },

  create(input: CreateWorldBookInput) {
    return post<WorldBook>('/world-books', input)
  },

  update(id: string, input: UpdateWorldBookInput) {
    return put<WorldBook>(`/world-books/${id}`, input)
  },

  renameFolder(oldName: string, newName: string) {
    return post<RenameWorldBookFolderResponse>('/world-books/folders/rename', {
      old_name: oldName,
      new_name: newName,
    })
  },

  deleteFolder(name: string) {
    return post<DeleteWorldBookFolderResponse>('/world-books/folders/delete', { name })
  },

  delete(id: string) {
    return del<void>(`/world-books/${id}`)
  },

  // Entries
  listEntries(
    bookId: string,
    params?: {
      limit?: number
      offset?: number
      sort_by?: 'order' | 'priority' | 'created' | 'updated' | 'name'
      sort_dir?: 'asc' | 'desc'
      search?: string
      folder?: string
      tag?: string[]
      type?: 'trigger' | 'constant' | 'vector'
    },
    options?: RequestOptions,
  ) {
    const { tag, ...query } = params ?? {}
    const tags = new URLSearchParams()
    for (const value of tag ?? []) tags.append('tag', value)
    const suffix = tags.size ? `?${tags}` : ''
    return get<PaginatedResult<WorldBookEntry>>(`/world-books/${bookId}/entries${suffix}`, query, options)
  },

  /** Load every entry so book-wide tools are not limited by the editor's current page. */
  async listAllEntries(bookId: string, options?: RequestOptions) {
    const pageSize = 1000
    const data: WorldBookEntry[] = []
    let offset = 0
    let total = Number.POSITIVE_INFINITY

    while (offset < total) {
      const page = await get<PaginatedResult<WorldBookEntry>>(`/world-books/${bookId}/entries`, {
        limit: pageSize,
        offset,
        sort_by: 'order',
        sort_dir: 'asc',
      }, options)
      data.push(...page.data)
      total = page.total
      if (page.data.length === 0) break
      offset += page.data.length
    }

    return data
  },

  entryFolderAction(bookId: string, input: WorldBookEntryFolderActionInput) {
    return post<{ affected: number; target_book_id: string }>(`/world-books/${bookId}/entry-folders`, input)
  },

  getEntryOrganization(bookId: string) {
    return get<WorldBookEntryOrganizationSummary>(`/world-books/${bookId}/entry-organization`)
  },

  getEntry(bookId: string, entryId: string) {
    return get<WorldBookEntry>(`/world-books/${bookId}/entries/${entryId}`)
  },

  createEntry(bookId: string, input: CreateWorldBookEntryInput) {
    return post<WorldBookEntry>(`/world-books/${bookId}/entries`, input)
  },

  duplicateEntry(bookId: string, entryId: string, input: DuplicateWorldBookEntryInput = {}) {
    return post<WorldBookEntry>(`/world-books/${bookId}/entries/${entryId}/duplicate`, input)
  },

  reorderEntries(bookId: string, input: ReorderWorldBookEntriesInput) {
    return post<{ success: boolean; count: number }>(`/world-books/${bookId}/entries/reorder`, input)
  },

  bulkEntryAction(bookId: string, input: WorldBookEntryBulkActionInput) {
    return post<WorldBookEntryBulkActionResult>(`/world-books/${bookId}/entries/bulk`, input)
  },

  updateEntry(bookId: string, entryId: string, input: UpdateWorldBookEntryInput) {
    return put<WorldBookEntry>(`/world-books/${bookId}/entries/${entryId}`, input)
  },

  setEntryExtensionNamespace(bookId: string, entryId: string, namespace: string, value: unknown) {
    return patch<{
      entity: 'world_book_entry'
      id: string
      namespace: string
      value: unknown
      extensions: Record<string, any>
    }>(`/world-books/${bookId}/entries/${entryId}/extensions/${encodeURIComponent(namespace)}`, { value })
  },

  deleteEntry(bookId: string, entryId: string, expectedRevision?: number) {
    const suffix = expectedRevision === undefined ? '' : `?expected_revision=${encodeURIComponent(String(expectedRevision))}`
    return del<void>(`/world-books/${bookId}/entries/${entryId}${suffix}`)
  },

  export(bookId: string, format: WorldBookExportFormat = 'lumiverse') {
    return get<Record<string, any>>(`/world-books/${bookId}/export`, { format })
  },

  bulkDelete(ids: string[]) {
    return post<{ deleted: string[] }>('/world-books/bulk-delete', { ids })
  },

  bulkMoveFolder(ids: string[], folder: string) {
    return post<{ updated: number }>('/world-books/bulk-move-folder', { ids, folder })
  },

  async downloadWorldBookArchive(ids: string[], format: WorldBookExportFormat) {
    const prepared = await post<{ archiveUrl: string; filename: string }>(
      '/world-books/bulk-export/prepare', { ids, format },
    )
    await triggerUrlDownload(prepared.archiveUrl, prepared.filename)
  },

  async downloadWorldBook(bookId: string, bookName: string, format: WorldBookExportFormat = 'lumiverse') {
    const data = await worldBooksApi.export(bookId, format)
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    await triggerBlobDownload(blob, `${sanitizeDownloadName(bookName)}.json`)
  },

  importFile(file: File, options?: RequestOptions) {
    const params = new URLSearchParams()
    const originalName = file.name.replace(/\.[^.]+$/, '').trim()
    if (originalName) params.set('originalName', originalName)
    params.set('defaultDescription', `Uploaded at ${new Date().toLocaleString()}`)
    return postRaw<{ world_book: WorldBook; entry_count: number }>(
      `/world-books/import?${params.toString()}`,
      file,
      { contentType: 'application/json', timeout: 300_000, ...options },
    )
  },

  importJson(payload: Record<string, any>, options?: RequestOptions) {
    return post<{ world_book: WorldBook; entry_count: number }>(
      '/world-books/import',
      payload,
      { timeout: 300_000, ...options },
    )
  },

  importUrl(url: string, options?: RequestOptions) {
    return post<{ world_book: WorldBook; entry_count: number }>(
      '/world-books/import-url',
      { url },
      { timeout: 300_000, ...options },
    )
  },

  importCharacterBook(characterId: string) {
    return post<{ world_book: WorldBook; entry_count: number }>('/world-books/import-character-book', { characterId })
  },

  getVectorSummary(bookId: string, options?: RequestOptions) {
    return get<WorldBookVectorSummary>(`/world-books/${bookId}/vector-summary`, undefined, options)
  },

  setSemanticActivation(bookId: string, enabled: boolean) {
    return post<{ summary: WorldBookVectorSummary; updated_entries: number }>(
      `/world-books/${bookId}/semantic-activation`,
      { enabled }
    )
  },

  getConvertToVectorizedPreview(bookId: string) {
    return get<{
      total: number
      eligible: number
      keys_to_clear: number
      keys_retained: number
      constant_skipped: number
      already_vectorized: number
      empty_skipped: number
      disabled_skipped: number
    }>(`/world-books/${bookId}/convert-to-vectorized/preview`)
  },

  convertToVectorized(bookId: string) {
    return post<{ summary: WorldBookVectorSummary; converted: number }>(
      `/world-books/${bookId}/convert-to-vectorized`
    )
  },

  getDiagnostics(bookId: string, chatId: string) {
    return post<WorldBookDiagnostics>(`/world-books/${bookId}/diagnostics`, { chatId })
  },

  reindexVectors(
    bookId: string,
    options?: {
      batchSize?: number
      onProgress?: (progress: WorldBookReindexProgress) => void
    }
  ) {
    const body: Record<string, any> = {}
    if (options?.batchSize) body.batch_size = options.batchSize

    if (options?.onProgress) {
      // SSE streaming mode
      return new Promise<WorldBookReindexResult>(
        async (resolve, reject) => {
          try {
            const res = await fetch(`/api/v1/embeddings/world-books/${encodeURIComponent(bookId)}/reindex`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
              },
              credentials: 'include',
              body: JSON.stringify(body),
            })
            if (!res.ok) {
              const err = await res.json().catch(() => ({ error: 'Reindex failed' }))
              reject(new Error(err.error || `HTTP ${res.status}`))
              return
            }
            const reader = res.body?.getReader()
            if (!reader) {
              reject(new Error('No response body'))
              return
            }
            const decoder = new TextDecoder()
            let buffer = ''
            let finalResult: any = null

            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })

              const lines = buffer.split('\n')
              buffer = lines.pop() || ''

              let eventType = ''
              for (const line of lines) {
                if (line.startsWith('event: ')) {
                  eventType = line.slice(7).trim()
                } else if (line.startsWith('data: ')) {
                  const data = JSON.parse(line.slice(6))
                  if (eventType === 'progress') {
                    options.onProgress!(data)
                  } else if (eventType === 'done') {
                    finalResult = data
                  } else if (eventType === 'error') {
                    reject(new Error(data.error || 'Reindex failed'))
                    return
                  }
                }
              }
            }
            resolve(finalResult || {
              success: true,
              total: 0,
              current: 0,
              eligible: 0,
              indexed: 0,
              removed: 0,
              skipped_not_enabled: 0,
              skipped_disabled_or_empty: 0,
              failed: 0,
            })
          } catch (err: any) {
            reject(err)
          }
        }
      )
    }

    // Non-streaming fallback
    return post<WorldBookReindexResult>(
      `/embeddings/world-books/${encodeURIComponent(bookId)}/reindex`,
      body
    )
  },
}
