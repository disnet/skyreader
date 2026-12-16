import type { NodeColor } from './model';

/** The card colours, in the order the pickers show them. */
export const COLORS: NodeColor[] = ['yellow', 'blue', 'green', 'pink', 'purple', 'gray'];

/** What each colour looks like in a picker. */
export const SWATCH: Record<NodeColor, string> = {
  yellow: '#fff4b8',
  blue: '#d9ebff',
  green: '#daf5dc',
  pink: '#ffdcea',
  purple: '#e9defd',
  gray: '#eef0f3',
};
