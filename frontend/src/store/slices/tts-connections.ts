import type { StateCreator } from 'zustand'
import type { AppStore, TtsConnectionsSlice } from '@/types/store'
import type { TtsConnectionProfile } from '@/types/api'
import { insertProfileWithOrder, normalizeConnectionsOrder, reorderProfiles } from './connections-order-merge'

export const createTtsConnectionsSlice: StateCreator<AppStore, [], [], TtsConnectionsSlice> = (set, get) => ({
  ttsProfiles: [],
  ttsProviders: [],

  setTtsProfiles: (profiles) =>
    set((state) => ({
      ttsProfiles: reorderProfiles(profiles, normalizeConnectionsOrder(state.connectionsOrder).tts),
    })),

  addTtsProfile: (profile, options) => {
    let orderToPersist: AppStore['connectionsOrder'] | null = null
    set((state) => {
      const connectionsOrder = normalizeConnectionsOrder(state.connectionsOrder)
      const inserted = insertProfileWithOrder(state.ttsProfiles, connectionsOrder.tts, profile, options)
      if (inserted.orderChanged) orderToPersist = { ...connectionsOrder, tts: inserted.order }
      return { ttsProfiles: inserted.profiles }
    })
    if (orderToPersist) get().setSetting('connectionsOrder', orderToPersist, 'state-sync')
  },

  updateTtsProfile: (id, updates) =>
    set((state) => ({
      ttsProfiles: state.ttsProfiles.map((p) => (p.id === id ? { ...p, ...updates } : p)),
    })),

  removeTtsProfile: (id) =>
    set((state) => ({
      ttsProfiles: state.ttsProfiles.filter((p) => p.id !== id),
    })),

  applyTtsProfileOrder: (orderedIds) =>
    set((state) => ({
      ttsProfiles: orderedIds
        .map((id) => state.ttsProfiles.find((p) => p.id === id))
        .filter((p): p is TtsConnectionProfile => Boolean(p)),
    })),

  setTtsProviders: (providers) => set({ ttsProviders: providers }),
})
