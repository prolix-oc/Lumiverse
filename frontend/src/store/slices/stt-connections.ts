import type { StateCreator } from 'zustand'
import type { AppStore, SttConnectionsSlice } from '@/types/store'
import type { SttConnectionProfile } from '@/types/api'
import { insertProfileWithOrder, normalizeConnectionsOrder, reorderProfiles } from './connections-order-merge'

export const createSttConnectionsSlice: StateCreator<AppStore, [], [], SttConnectionsSlice> = (set, get) => ({
  sttProfiles: [],
  sttProviders: [],

  setSttProfiles: (profiles) =>
    set((state) => ({
      sttProfiles: reorderProfiles(profiles, normalizeConnectionsOrder(state.connectionsOrder).stt),
    })),

  addSttProfile: (profile, options) => {
    let orderToPersist: AppStore['connectionsOrder'] | null = null
    set((state) => {
      const connectionsOrder = normalizeConnectionsOrder(state.connectionsOrder)
      const inserted = insertProfileWithOrder(state.sttProfiles, connectionsOrder.stt, profile, options)
      if (inserted.orderChanged) orderToPersist = { ...connectionsOrder, stt: inserted.order }
      return { sttProfiles: inserted.profiles }
    })
    if (orderToPersist) get().setSetting('connectionsOrder', orderToPersist, 'state-sync')
  },

  updateSttProfile: (id, updates) =>
    set((state) => ({
      sttProfiles: state.sttProfiles.map((p) => (p.id === id ? { ...p, ...updates } : p)),
    })),

  removeSttProfile: (id) =>
    set((state) => ({
      sttProfiles: state.sttProfiles.filter((p) => p.id !== id),
    })),

  applySttProfileOrder: (orderedIds) =>
    set((state) => ({
      sttProfiles: orderedIds
        .map((id) => state.sttProfiles.find((p) => p.id === id))
        .filter((p): p is SttConnectionProfile => Boolean(p)),
    })),

  setSttProviders: (providers) => set({ sttProviders: providers }),
})
