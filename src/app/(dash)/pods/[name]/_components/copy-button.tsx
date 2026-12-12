'use client';

import { useEffect, useRef, useState } from 'react';
import btn from '@/components/button.module.css';
import { Icon } from '@/components/ui/icon';
import s from './pod.module.css';

export function CopyButton({ text, label, what = 'address' }: { text: string; label: string; what?: string }) {
  const [said, setSaid] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setSaid('Copied.');
    } catch {
      setSaid(`Couldn't copy. Select the ${what} and copy it instead.`);
    }
    timer.current = setTimeout(() => setSaid(''), 4000);
  };
  return (
    <>
      <span role="status" className={s.small}>
        {said}
      </span>
      <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={() => void copy()}>
        <Icon name="copy" small />
        {label}
      </button>
    </>
  );
}
