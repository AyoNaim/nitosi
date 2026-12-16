import { create } from 'zustand';

interface LocationState {
  activeArea: string;
  setActiveArea: (area: string) => void;
}

export const useLocationStore = create<LocationState>((set) => ({
  activeArea: 'All Osogbo',
  setActiveArea: (activeArea) => set({ activeArea }),
}));
