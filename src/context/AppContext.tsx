import { useState, useCallback, type ReactNode } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { AppState, MOT, BrandMessage, Dimension, TAType } from '../types';
import { MAX_MOTS, MAX_MESSAGES_PER_DIMENSION } from '../types';
import { AppContext } from './useAppContext';
import { initialState as emptyState } from './initialState';

interface AppProviderProps {
  children: ReactNode;
  /** 從伺服器載入的畫布；省略時用空白初始狀態。 */
  initialState?: AppState;
}

export function AppProvider({ children, initialState }: AppProviderProps) {
  const [state, setState] = useState<AppState>(initialState ?? emptyState);

  const setBrandName = useCallback((name: string) => {
    setState((prev) => ({ ...prev, brandName: name }));
  }, []);

  const setTADescription = useCallback((desc: string) => {
    setState((prev) => ({
      ...prev,
      targetAudience: { ...prev.targetAudience, description: desc },
    }));
  }, []);

  const setTAType = useCallback((type: TAType) => {
    setState((prev) => ({
      ...prev,
      targetAudience: { ...prev.targetAudience, type },
    }));
  }, []);

  const addBrandMessage = useCallback((dimension: Dimension): boolean => {
    let added = false;
    setState((prev) => {
      const count = prev.brandMessages.filter((m) => m.dimension === dimension).length;
      if (count >= MAX_MESSAGES_PER_DIMENSION) return prev;
      added = true;
      const newMsg: BrandMessage = { id: uuidv4(), dimension, text: '' };
      return { ...prev, brandMessages: [...prev.brandMessages, newMsg] };
    });
    return added;
  }, []);

  const updateBrandMessage = useCallback((id: string, text: string) => {
    setState((prev) => ({
      ...prev,
      brandMessages: prev.brandMessages.map((m) =>
        m.id === id ? { ...m, text } : m
      ),
    }));
  }, []);

  const deleteBrandMessage = useCallback((id: string) => {
    setState((prev) => {
      // Also clear linkedMessageId on MOTs that referenced this message
      const updatedMots = prev.mots.map((mot) =>
        mot.linkedMessageId === id ? { ...mot, linkedMessageId: '' } : mot
      );
      return {
        ...prev,
        brandMessages: prev.brandMessages.filter((m) => m.id !== id),
        mots: updatedMots,
      };
    });
  }, []);

  const getMessagesForDimension = useCallback(
    (dimension: Dimension) =>
      state.brandMessages.filter((m) => m.dimension === dimension),
    [state.brandMessages]
  );

  const addMOT = useCallback((): boolean => {
    let added = false;
    setState((prev) => {
      if (prev.mots.length >= MAX_MOTS) return prev;
      added = true;
      const newMOT: MOT = {
        id: uuidv4(),
        dimension: '進店率',
        elementWho: '',
        elementContext: '',
        elementFeeling: '',
        peakEndTag: '一般',
        linkedMessageId: '',
        cognitiveSystem: '系統一',
        emotionalMotive: '五感刺激快樂',
        growthType: '增量',
      };
      return { ...prev, mots: [...prev.mots, newMOT] };
    });
    return added;
  }, []);

  const updateMOT = useCallback((id: string, updates: Partial<Omit<MOT, 'id'>>) => {
    setState((prev) => ({
      ...prev,
      mots: prev.mots.map((m) => {
        if (m.id !== id) return m;
        const updated = { ...m, ...updates };
        // If dimension changed, clear linked message (different pool)
        if (updates.dimension && updates.dimension !== m.dimension) {
          updated.linkedMessageId = '';
        }
        return updated;
      }),
    }));
  }, []);

  const deleteMOT = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      mots: prev.mots.filter((m) => m.id !== id),
    }));
  }, []);

  const setX3Cell = useCallback((cellNum: number, value: string) => {
    setState((prev) => ({
      ...prev,
      x3Canvas: { ...prev.x3Canvas, [cellNum]: value },
    }));
  }, []);

  const setX3SelectedMotId = useCallback((id: string) => {
    setState((prev) => ({ ...prev, x3SelectedMotId: id }));
  }, []);

  return (
    <AppContext.Provider
      value={{
        state,
        setBrandName,
        setTADescription,
        setTAType,
        addBrandMessage,
        updateBrandMessage,
        deleteBrandMessage,
        getMessagesForDimension,
        addMOT,
        updateMOT,
        deleteMOT,
        setX3Cell,
        setX3SelectedMotId,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}
