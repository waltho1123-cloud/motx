import type { AppState } from '../types';

export const initialState: AppState = {
  brandName: '',
  targetAudience: {
    description: '',
    type: '小紅',
  },
  brandMessages: [],
  mots: [],
  x3Canvas: {},
  x3SelectedMotId: '',
};
