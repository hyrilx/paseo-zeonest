import type { Preferences } from "../shared/settings";

type PreferencesReader = () => Promise<Preferences | null>;

let currentReader: PreferencesReader | undefined;

export function bindPreferencesReader(reader: PreferencesReader): () => void {
  currentReader = reader;
  return () => {
    if (currentReader === reader) currentReader = undefined;
  };
}

export async function readPreferences(): Promise<Preferences | null> {
  if (!currentReader) return null;
  return currentReader();
}
