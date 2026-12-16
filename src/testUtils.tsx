import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { LiveRegionProvider } from './components/LiveRegionProvider';

export function renderWithLiveRegions(ui: ReactElement) {
  return render(ui, { wrapper: LiveRegionProvider });
}
