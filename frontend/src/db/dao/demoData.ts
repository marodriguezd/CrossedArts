import { platformAdapter } from '../../platform/index.ts';
import {
  countAllDataRows,
  countDemoRows,
  listDemoResourceIds,
  readDemoManifest
} from '../demoManifest.ts';

/**
 * Lecturas del ciclo de vida demo para la UI, SIEMPRE vía el adapter activo:
 * el mismo código vale para web, el espejo Tauri, Capacitor local y el cliente
 * hub (que lee el manifiesto de la base del anfitrión, aunque no pueda tocarlo).
 */
export const demoDataDao = {
  /** Ids de learning_resource marcados como demo: el distintivo de las tarjetas. */
  async getDemoResourceIds(): Promise<string[]> {
    const db = platformAdapter.getDatabase();
    return listDemoResourceIds(db);
  },

  /** Todos los ids marcados como demo, de cualquier tabla (p. ej. práctica). */
  async getDemoItemIds(): Promise<string[]> {
    const db = platformAdapter.getDatabase();
    const ids: string[] = [];
    for (const rows of readDemoManifest(db).values()) ids.push(...rows);
    return ids;
  },

  async hasDemoData(): Promise<boolean> {
    const db = platformAdapter.getDatabase();
    return countDemoRows(db) > 0;
  },

  /** Cualquier dato en cualquier tabla de datos: la condición de confirmación
   * antes de aplicar un preset (que reemplaza la base entera). */
  async hasAnyData(): Promise<boolean> {
    const db = platformAdapter.getDatabase();
    return countAllDataRows(db) > 0;
  }
};
