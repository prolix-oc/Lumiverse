import type { StateCreator } from 'zustand'
import type { AppStore, DecisionConnectionsSlice } from '@/types/store'
import type { DecisionConnectionProfile } from '@/types/api'
import { insertProfileWithOrder, normalizeConnectionsOrder, reorderProfiles } from './connections-order-merge'

export const createDecisionConnectionsSlice: StateCreator<AppStore, [], [], DecisionConnectionsSlice> = (set, get) => ({
  decisionProfiles: [],
  decisionProviders: [],

  setDecisionProfiles: (profiles) =>
    set((state) => ({
      decisionProfiles: reorderProfiles(profiles, normalizeConnectionsOrder(state.connectionsOrder).decision),
    })),

  addDecisionProfile: (profile, options) => {
    let orderToPersist: AppStore['connectionsOrder'] | null = null
    set((state) => {
      const connectionsOrder = normalizeConnectionsOrder(state.connectionsOrder)
      const inserted = insertProfileWithOrder(state.decisionProfiles, connectionsOrder.decision, profile, options)
      if (inserted.orderChanged) orderToPersist = { ...connectionsOrder, decision: inserted.order }
      return { decisionProfiles: inserted.profiles }
    })
    if (orderToPersist) get().setSetting('connectionsOrder', orderToPersist, 'state-sync')
  },

  updateDecisionProfile: (id, updates) =>
    set((state) => ({
      decisionProfiles: state.decisionProfiles.map((p) => (p.id === id ? { ...p, ...updates } : p)),
    })),

  removeDecisionProfile: (id) =>
    set((state) => ({
      decisionProfiles: state.decisionProfiles.filter((p) => p.id !== id),
    })),

  applyDecisionProfileOrder: (orderedIds) =>
    set((state) => ({
      decisionProfiles: orderedIds
        .map((id) => state.decisionProfiles.find((p) => p.id === id))
        .filter((p): p is DecisionConnectionProfile => Boolean(p)),
    })),

  setDecisionProviders: (providers) => set({ decisionProviders: providers }),
})
