/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Stats Worker origin, e.g. https://crossed-wires-stats.<you>.workers.dev; unset = no stats */
  readonly VITE_STATS_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
