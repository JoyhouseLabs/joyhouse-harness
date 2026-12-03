/** Cordis plugin name for the JoyHouse product integration. */
export const name = 'joyhouse-workbench'

/**
 * Activates the package Host face reserved for JoyHouse product invariants.
 * Privileged checkout and credential provisioning stay in the Tauri host;
 * browser code reaches them only through the narrow desktop bridge.
 */
export function apply(): void {}
