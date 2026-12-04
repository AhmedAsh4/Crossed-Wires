export interface PlayerPreferences {
  muted: boolean;
  hardMode: boolean;
}

const PREFS_STORAGE_KEY = "crossed-wires:prefs:v1";

const DEFAULT_PREFERENCES: PlayerPreferences = {
  muted: false,
  hardMode: false,
};

export function loadPreferences(): PlayerPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<PlayerPreferences>;
    return {
      muted: Boolean(parsed.muted),
      hardMode: Boolean(parsed.hardMode),
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(prefs: PlayerPreferences): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}
