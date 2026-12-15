import { createContext, useContext } from 'react';

export type LiveRegionContextValue = Readonly<{
  announceStatus: (message: string) => void;
  announceAlert: (message: string) => void;
  clearAlert: () => void;
}>;

const noop = () => {};

export const LiveRegionContext = createContext<LiveRegionContextValue>({
  announceStatus: noop,
  announceAlert: noop,
  clearAlert: noop,
});

export function useLiveRegions() {
  return useContext(LiveRegionContext);
}
