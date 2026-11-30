'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { addSharedTxt, patchPod, type PatchBody } from './pod-api';
import { SHARED_ADDED, SHARED_PENDING } from './shared-verification';

export const ON_ITS_WAY = 'Saved. It goes live as soon as DNS has it.';

export function usePodSave(name: string) {
  const router = useRouter();
  const [notice, setNotice] = useState('');
  const save = async (body: PatchBody, done = 'Saved.', onSaved?: (pending: boolean) => void): Promise<string | null> => {
    setNotice('');
    const r = await patchPod(name, body);
    if (!r.ok) return r.error;
    setNotice(r.status === 202 ? ON_ITS_WAY : done);
    onSaved?.(r.status === 202);
    router.refresh();
    return null;
  };
  const addShared = async (v: { preset: string; value: string }): Promise<string | null> => {
    setNotice('');
    const r = await addSharedTxt(name, v.preset, v.value);
    if (!r.ok) return r.error;
    setNotice(r.status === 202 ? SHARED_PENDING : SHARED_ADDED);
    router.refresh();
    return null;
  };
  return { notice, setNotice, save, addShared };
}
