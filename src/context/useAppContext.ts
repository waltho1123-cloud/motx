import { createContext, useContext } from 'react';
import type { AppState, MOT, BrandMessage, Dimension, TAType } from '../types';

export interface AppContextValue {
  state: AppState;
  setBrandName: (name: string) => void;
  setTADescription: (desc: string) => void;
  setTAType: (type: TAType) => void;
  addBrandMessage: (dimension: Dimension) => boolean;
  updateBrandMessage: (id: string, text: string) => void;
  deleteBrandMessage: (id: string) => void;
  getMessagesForDimension: (dimension: Dimension) => BrandMessage[];
  addMOT: () => boolean;
  updateMOT: (id: string, updates: Partial<Omit<MOT, 'id'>>) => void;
  deleteMOT: (id: string) => void;
  setX3Cell: (cellNum: number, value: string) => void;
  setX3SelectedMotId: (id: string) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppContext() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used within AppProvider');
  return ctx;
}
