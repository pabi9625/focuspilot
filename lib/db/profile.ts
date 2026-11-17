import { getSupabase } from './client';
import { ProfileRow } from './schema';

/** The signed-in user's profile. RLS returns only their own row. */
export async function fetchMyProfile(): Promise<ProfileRow | null> {
  const { data, error } = await getSupabase().from('profiles').select('*').maybeSingle();
  if (error) throw new Error(`Could not load your profile: ${error.message}`);
  return data ? ProfileRow.parse(data) : null;
}

export async function setMyMode(userId: string, mode: ProfileRow['mode']): Promise<ProfileRow> {
  const { data, error } = await getSupabase()
    .from('profiles')
    .update({ mode })
    .eq('user_id', userId)
    .select('*')
    .single();
  if (error) throw new Error(`Could not change mode: ${error.message}`);
  return ProfileRow.parse(data);
}
