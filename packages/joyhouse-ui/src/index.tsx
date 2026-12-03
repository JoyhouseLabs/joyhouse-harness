import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type { ModuleId, Navigation, NavigationState } from './navigation.js';
export { createNavigation } from './navigation.js';
export type { ModuleId, Navigation, NavigationState } from './navigation.js';

export interface WorkspaceProps {
  navigation: Navigation;
  state: NavigationState;
  controls: ReactNode;
}
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'joyhouse.workspace': { kind: 'list'; scope: 'root'; owner: WorkspaceProps };
  }
}
export function useNavigation(navigation: Navigation): NavigationState {
  return useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot);
}

/** Hidden panes stay mounted so textarea selection, scroll and draft state survive. */
export function ModulePane({ id, state, children }: { id: ModuleId; state: NavigationState; children: ReactNode }): React.JSX.Element {
  return <section data-joyhouse-module={id} hidden={state.active !== id}
    style={{ display: state.active === id ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
    {children}
  </section>;
}
