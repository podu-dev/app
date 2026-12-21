import { NAME_MAX_LENGTH, NAME_MAX_REPEAT } from './constants';

/** One character NAME_MAX_REPEAT or more times in a row. */
export const REPEAT_RUN = new RegExp(`(.)\\1{${NAME_MAX_REPEAT - 1},}`);
const fits = (n: string) => n.length <= NAME_MAX_LENGTH && !REPEAT_RUN.test(n);

/** The "taken" answer: up to two suggestions, only ones the length and repeat rules would accept. Plain, so client code can use it. */
export function takenMessage(name: string): string {
  const ideas = [`${name}-dev`, `${name}codes`].filter(fits);
  if (ideas.length === 2) return `Taken. Try ${ideas[0]} or ${ideas[1]}.`;
  if (ideas.length === 1) return `Taken. Try ${ideas[0]}.`;
  return 'Taken. Try another name.';
}
