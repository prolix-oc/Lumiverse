import type { StateCreator } from 'zustand'
import type { PacksSlice } from '@/types/store'
import type { Pack, PackWithItems, LumiaItem, LoomItem } from '@/types/api'
import { settingsApi } from '@/api/settings'

export const createPacksSlice: StateCreator<PacksSlice> = (set) => ({
  packs: [],
  selectedPackId: null,
  workshopPackId: null,
  packSearchQuery: '',
  packFilterTab: 'all',
  packSortField: 'updated',
  selectedDefinition: null,
  selectedChimeraDefinitions: [],
  selectedBehaviors: [],
  selectedPersonalities: [],
  selectedLoomStyles: [],
  selectedLoomUtils: [],
  selectedLoomRetrofits: [],
  packsWithItems: {},

  setPacks: (packs: Pack[]) => set({ packs }),
  addPack: (pack: Pack) => set((s) => ({ packs: [pack, ...s.packs] })),
  updatePackInStore: (id: string, pack: Pack) =>
    set((s) => ({
      packs: s.packs.map((p) => (p.id === id ? pack : p)),
      packsWithItems: s.packsWithItems[id]
        ? { ...s.packsWithItems, [id]: { ...s.packsWithItems[id], ...pack } }
        : s.packsWithItems,
    })),
  removePack: (id: string) => set((s) => {
    const { [id]: _, ...packsWithItems } = s.packsWithItems
    return {
      packs: s.packs.filter((p) => p.id !== id),
      packsWithItems,
      selectedPackId: s.selectedPackId === id ? null : s.selectedPackId,
      workshopPackId: s.workshopPackId === id ? null : s.workshopPackId,
    }
  }),
  setSelectedPackId: (id: string | null) => set({ selectedPackId: id }),
  setWorkshopPackId: (id: string | null) => set({ workshopPackId: id }),
  setPackSearchQuery: (query: string) => set({ packSearchQuery: query }),
  setPackFilterTab: (tab) => {
    set({ packFilterTab: tab })
    settingsApi.put('packFilterTab', tab).catch(() => {})
  },
  setPackSortField: (field) => {
    set({ packSortField: field })
    settingsApi.put('packSortField', field).catch(() => {})
  },
  setSelectedDefinition: (def: LumiaItem | null) => {
    set({ selectedDefinition: def })
    settingsApi.put('selectedDefinition', def).catch(() => {})
  },
  setSelectedChimeraDefinitions: (definitions: LumiaItem[]) => {
    set({ selectedChimeraDefinitions: definitions })
    settingsApi.put('selectedChimeraDefinitions', definitions).catch(() => {})
  },
  setSelectedBehaviors: (behaviors: LumiaItem[]) => {
    set({ selectedBehaviors: behaviors })
    settingsApi.put('selectedBehaviors', behaviors).catch(() => {})
  },
  setSelectedPersonalities: (personalities: LumiaItem[]) => {
    set({ selectedPersonalities: personalities })
    settingsApi.put('selectedPersonalities', personalities).catch(() => {})
  },
  setSelectedLoomStyles: (items: LoomItem[]) => {
    set({ selectedLoomStyles: items })
    settingsApi.put('selectedLoomStyles', items).catch(() => {})
  },
  setSelectedLoomUtils: (items: LoomItem[]) => {
    set({ selectedLoomUtils: items })
    settingsApi.put('selectedLoomUtils', items).catch(() => {})
  },
  setSelectedLoomRetrofits: (items: LoomItem[]) => {
    set({ selectedLoomRetrofits: items })
    settingsApi.put('selectedLoomRetrofits', items).catch(() => {})
  },
  setPackWithItems: (id: string, data: PackWithItems) =>
    set((s) => ({ packsWithItems: { ...s.packsWithItems, [id]: data } })),
})
