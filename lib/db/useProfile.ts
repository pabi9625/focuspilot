import { useCallback, useEffect, useState } from 'react';
import { fetchMyProfile, setMyMode } from './profile';
import type { ProfileRow } from './schema';

export function useProfile(userId: string | null) {
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setProfile(null);
    if (!userId) return;
    let active = true;
    fetchMyProfile()
      .then((p) => {
        if (active) setProfile(p);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [userId]);

  const setMode = useCallback(
    async (mode: ProfileRow['mode']) => {
      if (!userId) return;
      setSaving(true);
      setError(null);
      try {
        setProfile(await setMyMode(userId, mode));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    },
    [userId],
  );

  return { profile, error, saving, setMode };
}
